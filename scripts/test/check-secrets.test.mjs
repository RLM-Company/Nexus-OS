import process from "node:process";
import { URL } from "node:url";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";

const fixtureKey = "sk-" + "S".repeat(32);
const temporaryRoot = realpathSync(tmpdir());
function repository(run) {
  const directory = mkdtempSync(join(temporaryRoot, "cosmora-secret-scan-"));
  const git = (...args) => execFileSync("git", args, { cwd: directory, stdio: "pipe" });
  try {
    git("init", "--quiet");
    mkdirSync(join(directory, "scripts"));
    copyFileSync(
      new URL("../check-secrets.mjs", import.meta.url),
      join(directory, "scripts/check-secrets.mjs")
    );
    writeFileSync(join(directory, ".gitignore"), ".env\nprivate/\n");
    const scan = () =>
      spawnSync(process.execPath, ["scripts/check-secrets.mjs"], {
        cwd: directory,
        encoding: "utf8"
      });
    run({ directory, git, scan });
  } finally {
    const cleanupTarget = realpathSync(directory);
    assert.equal(dirname(cleanupTarget), temporaryRoot);
    assert.ok(basename(cleanupTarget).startsWith("cosmora-secret-scan-"));
    rmSync(cleanupTarget, { recursive: true, force: true });
  }
}

test("ignored runtime credentials do not become source findings", () =>
  repository(({ directory, scan }) => {
    writeFileSync(join(directory, ".env"), `MODEL_API_KEY=${fixtureKey}\n`);
    const result = scan();
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Secret scan passed/);
  }));

test("new non-ignored source containing a key fails without printing the key", () =>
  repository(({ directory, scan }) => {
    writeFileSync(join(directory, "runtime.json"), JSON.stringify({ credential: fixtureKey }));
    const result = scan();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /runtime.json: OpenAI-style key/);
    assert.ok(!result.stderr.includes(fixtureKey));
  }));

test("a PEM header in a test file still blocks delivery without printing the header", () =>
  repository(({ directory, git, scan }) => {
    const header = ["-----BEGIN", "PRIVATE KEY-----"].join(" ");
    writeFileSync(join(directory, "fixture.test.ts"), JSON.stringify(header));
    git("add", "fixture.test.ts");
    writeFileSync(join(directory, "fixture.test.ts"), "export {};");
    const result = scan();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fixture\.test\.ts \(staged\): private key/);
    assert.ok(!result.stderr.includes(header));
  }));

test("force-adding an ignored environment file still fails", () =>
  repository(({ directory, git, scan }) => {
    writeFileSync(join(directory, ".env"), `MODEL_API_KEY=${fixtureKey}\n`);
    git("add", "-f", ".env");
    const result = scan();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /configured model credential/);
    assert.ok(!result.stderr.includes(fixtureKey));
  }));

test("scan Python sources and block staged private search settings without logging either value", () =>
  repository(({ directory, git, scan }) => {
    mkdirSync(join(directory, "private"));
    const secret = "1".repeat(64);
    writeFileSync(
      join(directory, "private", "search-settings.yml"),
      `server:\n  secret_key: "${secret}"\n`
    );
    assert.equal(scan().status, 0);
    git("add", "-f", "private/search-settings.yml");
    writeFileSync(join(directory, "init-search.py"), `credential = "${fixtureKey}"`);
    const result = scan();
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /private\/search-settings\.yml \(staged\): private search settings/
    );
    assert.match(result.stderr, /init-search\.py: OpenAI-style key/);
    for (const value of [secret, fixtureKey]) {
      assert.ok(!(result.stdout + result.stderr).includes(value));
    }
  }));

test("a clean working copy cannot hide a credential already staged for commit", () =>
  repository(({ directory, git, scan }) => {
    writeFileSync(join(directory, "runtime.json"), JSON.stringify({ credential: fixtureKey }));
    git("add", "runtime.json");
    writeFileSync(
      join(directory, "runtime.json"),
      JSON.stringify({ credential: "replace-privately" })
    );
    const result = scan();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /runtime.json \(staged\): OpenAI-style key/);
    assert.ok(!result.stderr.includes(fixtureKey));
  }));

test("tracked source in a directory previously excluded by name is checked", () =>
  repository(({ directory, git, scan }) => {
    mkdirSync(join(directory, "data"));
    writeFileSync(join(directory, "data/config.json"), JSON.stringify({ credential: fixtureKey }));
    git("add", "data/config.json");
    assert.equal(scan().status, 1);
  }));

test("example credentials remain allowed", () =>
  repository(({ directory, scan }) => {
    writeFileSync(
      join(directory, ".env.example"),
      "MODEL_API_KEY=replace-privately-never-commit\n"
    );
    assert.equal(scan().status, 0);
  }));

test("additional provider and MFA credentials are detected without disclosure", () =>
  repository(({ directory, git, scan }) => {
    const value = "a".repeat(64);
    writeFileSync(
      join(directory, ".env"),
      `KOSMORA_MFA_KEY="${value}"\nMODEL_PROVIDER_KEY_FIXTURE=opaque-fixture-value\n`
    );
    git("add", "-f", ".env");
    const result = scan();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /configured runtime credential/);
    assert.ok(!result.stderr.includes(value));
    assert.ok(!result.stderr.includes("opaque-fixture-value"));
  }));
