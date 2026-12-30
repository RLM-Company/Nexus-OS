import process from "node:process";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const textExtensions = new Set([
  ".cjs",
  ".env",
  ".js",
  ".json",
  ".jsx",
  ".html",
  ".md",
  ".mjs",
  ".ps1",
  ".py",
  ".sh",
  ".txt",
  ".sql",
  ".ts",
  ".tsx",
  ".yaml",
  ".yml"
]);

const isDotenvFileName = (name) => name === ".env" || name.startsWith(".env.");

const patterns = [
  { name: "private key", value: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "OpenAI-style key", value: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
  { name: "GitHub token", value: /\bgh[opsur]_[A-Za-z0-9]{30,}\b/ },
  { name: "GitHub fine-grained token", value: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
  { name: "AWS access key", value: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { name: "Google API key", value: /\bAIza[A-Za-z0-9_-]{35}\b/ },
  { name: "Slack token", value: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  { name: "NVIDIA API key", value: /\bnvapi-[A-Za-z0-9_-]{24,}\b/ }
];

// Scan tracked files (including force-added ignored files) and new source files.
// Private, ignored .env files are legitimate runtime inputs, not source artifacts.
const paths = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  {
    cwd: root,
    encoding: "utf8"
  }
)
  .split("\0")
  .filter(Boolean);
const isSource = (path) => {
  const name = path.split(/[\\/]/u).at(-1) ?? "";
  return isDotenvFileName(name) || textExtensions.has(extname(path));
};
const files = [...new Set(paths)].filter(isSource);
const staged = execFileSync(
  "git",
  ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
  {
    cwd: root,
    encoding: "utf8"
  }
)
  .split("\0")
  .filter((path) => path && isSource(path));
const indexSource = (path) => {
  try {
    return execFileSync("git", ["show", `:${path}`], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"]
    });
  } catch {
    throw new Error("Secret scan could not read staged source.");
  }
};

const findings = [];
const scanSource = (relativeFile, source, suffix = "") => {
  if (/(?:^|[\\/])private[\\/]search-settings\.yml$/iu.test(relativeFile)) {
    findings.push(`${relativeFile}${suffix}: private search settings`);
  }
  for (const pattern of patterns) {
    if (pattern.value.test(source)) {
      findings.push(`${relativeFile}${suffix}: ${pattern.name}`);
    }
  }
  if (isDotenvFileName(relativeFile.split(/[\\/]/u).at(-1) ?? "")) {
    for (const match of source.matchAll(
      /^\s*(?:export\s+)?(MODEL_API_KEY|MODEL_PROVIDER_KEY_[A-Z0-9_]+|KOSMORA_MFA_KEY|KOSMORA_MCP_SERVER_KEY_[A-Z0-9_]+|KOSMORA_[A-Z0-9_]*(?:CLIENT_SECRET|API_KEY|BOT_TOKEN|ENCRYPTION_KEY))\s*=([^\r\n]*)/gm
    )) {
      const value = match[2].trim().replace(/^["']|["']$/g, "");
      if (!value || /^(?:your-|replace-|example)/i.test(value)) continue;
      findings.push(
        `${relativeFile}${suffix}: configured ${match[1] === "MODEL_API_KEY" ? "model credential" : "runtime credential"}`
      );
    }
  }
};
for (const path of files) {
  const file = join(root, path);
  scanSource(
    relative(root, file),
    existsSync(file) ? readFileSync(file, "utf8") : indexSource(path)
  );
}
for (const path of staged) scanSource(path, indexSource(path), " (staged)");

if (findings.length > 0) {
  process.stderr.write(`Potential secrets detected:\n${findings.join("\n")}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write("Secret scan passed.\n");
}
