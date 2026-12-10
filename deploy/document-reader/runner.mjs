import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const imagePattern = /^sha256:[a-f0-9]{64}$/;
export function readerContainerArgs(image, name, operation, page, sha256) {
  if (
    !imagePattern.test(image) ||
    !/^kosmora-doc-reader-[a-f0-9-]{36}$/.test(name) ||
    !["info", "page", "docx"].includes(operation) ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isInteger(page) ||
    (operation === "page" ? page < 1 || page > 2000 : page !== 0)
  )
    throw Error("INVALID_READER_ARGUMENTS");
  return [
    "create",
    "--pull=never",
    "--name",
    name,
    "--label",
    "kosmora.document-reader=true",
    "--interactive",
    "--network=none",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--user=65534:65534",
    "--pids-limit=64",
    "--memory=512m",
    "--memory-swap=512m",
    "--cpus=1",
    "--log-driver=none",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777",
    image,
    operation,
    String(page),
    sha256
  ];
}

function command(args, { input, timeout = 10000, max = 65536 } = {}) {
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/docker", args, {
      env: { PATH: "/usr/bin:/bin", HOME: "/nonexistent" },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false
    });
    let count = 0;
    let failed = false;
    const output = [];
    const stop = () => {
      failed = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(stop, timeout);
    child.stdout.on("data", (chunk) => {
      count += chunk.length;
      if (count > max) stop();
      else output.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      count += chunk.length;
      if (count > max) stop();
    });
    child.stdin.on("error", () => {
      failed = true;
    });
    child.on("error", () => {
      failed = true;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: !failed && code === 0, output: Buffer.concat(output) });
    });
    child.stdin.end(input);
  });
}

export async function runReader(image, operation, page, sha256, input) {
  const name = "kosmora-doc-reader-" + randomUUID();
  const created = await command(readerContainerArgs(image, name, operation, page, sha256));
  // An ambiguous create cannot certify cleanup.
  if (!created.ok || !/^[a-f0-9]{64}$/.test(created.output.toString("utf8").trim()))
    return { cleanup_verified: false, ok: false };
  let result;
  let cleanup;
  try {
    result = await command(["start", "-ai", name], { input, timeout: 90000, max: 12500000 });
  } finally {
    const removed = await command(["rm", "--force", name]);
    const remaining = await command(["ps", "-aq", "--filter", "name=^/" + name + "$"]);
    cleanup = removed.ok && remaining.ok && !remaining.output.toString("utf8").trim();
  }
  if (!cleanup) return { cleanup_verified: false, ok: false };
  if (!result?.ok) return { cleanup_verified: true, ok: false };
  try {
    const parsed = JSON.parse(result.output.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return { cleanup_verified: true, ok: false };
    return { cleanup_verified: true, ok: true, result: { ...parsed, image } };
  } catch {
    return { cleanup_verified: true, ok: false };
  }
}

/** Requires exclusive ownership of the dedicated reader daemon. */
export async function removeOrphanReaders() {
  const args = ["ps", "-aq", "--filter", "label=kosmora.document-reader=true"];
  const before = await command(args);
  if (!before.ok) throw Error("READER_DAEMON_UNAVAILABLE");
  const ids = before.output.toString("utf8").trim().split(/\s+/).filter(Boolean);
  if (ids.some((id) => !/^[a-f0-9]{12,64}$/.test(id))) throw Error("INVALID_ORPHAN_ID");
  for (const id of ids) {
    if (!(await command(["rm", "--force", id])).ok) throw Error("ORPHAN_CLEANUP_UNVERIFIED");
  }
  const after = await command(args);
  if (!after.ok || after.output.toString("utf8").trim()) throw Error("ORPHAN_CLEANUP_UNVERIFIED");
}
