import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createContinuityBackup, verifyContinuityBackup } from "../../alpha/continuity-backup.mjs";
import { rehearseStagingRecovery } from "../staging-recovery-drill.mjs";
import { inspectStagingRecoveryHealth } from "../staging-recovery-monitor.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const commit = "b".repeat(40);
const fixture = async (t, invalidForeignKey = false) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-recovery-drill-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, "fixture.db");
  const artifacts = join(root, "artifacts");
  const backups = join(root, "backups");
  const scratchParent = join(root, "scratch");
  for (const dir of [artifacts, backups, scratchParent]) mkdirSync(dir);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(
      "PRAGMA foreign_keys=OFF; CREATE TABLE owners(id INTEGER PRIMARY KEY); CREATE TABLE artifacts(id INTEGER PRIMARY KEY, owner_id INTEGER REFERENCES owners(id)); INSERT INTO owners VALUES(1)"
    );
    db.prepare("INSERT INTO artifacts VALUES(1,?)").run(invalidForeignKey ? 9 : 1);
  } finally {
    db.close();
  }
  writeFileSync(join(artifacts, "report.txt"), "fixture data");
  const backup = await createContinuityBackup({
    database: dbPath,
    artifacts,
    parent: backups,
    offline: true
  });
  const input = {
    bundle: backup.directory,
    scratchParent,
    expectedManifestSha256: backup.manifestSha256,
    commit
  };
  return { root, input, backup, scratchParent };
};

const monitorFixture = async (t) => {
  const f = await fixture(t);
  const receipt = await rehearseStagingRecovery(f.input);
  const recoveryReceipt = join(f.root, "drill.json");
  const save = (value) => {
    const bytes = JSON.stringify(value);
    writeFileSync(recoveryReceipt, bytes);
    return hash(bytes);
  };
  const now = Date.parse(receipt.checked_at) + 10;
  const input = {
    bundle: f.backup.directory,
    trustedManifestSha256: f.backup.manifestSha256,
    recoveryReceipt,
    trustedRecoveryReceiptSha256: save(receipt),
    commit
  };
  const request = async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.ok(url.startsWith("http://127.0.0.1:"));
    if (url === "http://127.0.0.1:3000/")
      return new Response("fixture", { headers: { "content-type": "text/html" } });
    return new Response(JSON.stringify({ status: "ok", database: "ok" }));
  };
  const deps = { now: () => now, request };
  return { ...f, receipt, input, save, deps };
};

test("restore drill verifies bytes, logical integrity and source while cleaning only its copy", async (t) => {
  const f = await fixture(t);
  writeFileSync(join(f.scratchParent, "sentinel"), "keep");
  const report = await rehearseStagingRecovery(f.input);
  assert.equal(report.integrity_verified, true);
  assert.equal(report.foreign_keys_verified, true);
  assert.equal(report.artifact_files, 1);
  assert.equal(report.application_boot_verified, false);
  assert.equal(report.physical_offhost_independence_verified, false);
  assert.deepEqual(readdirSync(f.scratchParent), ["sentinel"]);
  const source = await verifyContinuityBackup(f.backup.directory, f.backup.manifestSha256);
  assert.equal(report.database_sha256, source.sqlite.sha256);
});

test("rejects foreign-key corruption and removes only failed disposable restore", async (t) => {
  const f = await fixture(t, true);
  await assert.rejects(rehearseStagingRecovery(f.input), /RECOVERY_DRILL_FOREIGN_KEYS_FAILED/u);
  assert.deepEqual(readdirSync(f.scratchParent), []);
  await verifyContinuityBackup(f.backup.directory, f.backup.manifestSha256);
});

test("requires a trusted manifest and rejects mutated artifact without a restore", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    rehearseStagingRecovery({ ...f.input, expectedManifestSha256: undefined }),
    /RECOVERY_DRILL_INPUT_INVALID/u
  );
  writeFileSync(join(f.backup.directory, "artifacts", "report.txt"), "other content");
  await assert.rejects(rehearseStagingRecovery(f.input), /Artifact checksum mismatch/u);
  assert.deepEqual(readdirSync(f.scratchParent), []);
});

test("healthy monitor binds candidate, backup, receipt and proxy without authorizing promotion", async (t) => {
  const f = await monitorFixture(t);
  const result = await inspectStagingRecoveryHealth(f.input, f.deps);
  assert.equal(result.healthy, true);
  assert.deepEqual(result.alerts, []);
  assert.equal(result.running_image_identity_verified, false);
  assert.equal(result.full_application_recovery_verified, false);
  assert.equal(result.deployment_authorized, false);
  assert.ok(!JSON.stringify(result).includes(f.root));
});

test("monitor rejects a receipt replaced on disk or bound to another candidate", async (t) => {
  const f = await monitorFixture(t);
  writeFileSync(
    f.input.recoveryReceipt,
    Buffer.concat([readFileSync(f.input.recoveryReceipt), Buffer.from(" ")])
  );
  const changed = await inspectStagingRecoveryHealth(f.input, f.deps);
  assert.deepEqual(changed.alerts, ["RECOVERY_DRILL_UNVERIFIED"]);
  const anchor = f.save({ ...f.receipt, commit: "c".repeat(40) });
  const wrong = await inspectStagingRecoveryHealth(
    { ...f.input, trustedRecoveryReceiptSha256: anchor },
    f.deps
  );
  assert.deepEqual(wrong.alerts, ["RECOVERY_DRILL_UNVERIFIED"]);
});

test("reports old or slow drill and broken web proxy as separate alerts", async (t) => {
  const f = await monitorFixture(t);
  const anchor = f.save({ ...f.receipt, elapsed_ms: 10_000 });
  const report = await inspectStagingRecoveryHealth(
    {
      ...f.input,
      trustedRecoveryReceiptSha256: anchor,
      maxDrillAgeMs: 1,
      maxDrillElapsedMs: 1000
    },
    {
      ...f.deps,
      request: (url, opts) =>
        url === "http://127.0.0.1:3000/api/v1/health"
          ? Promise.resolve(new Response("fixture failure", { status: 503 }))
          : f.deps.request(url, opts)
    }
  );
  assert.deepEqual(report.alerts, [
    "RECOVERY_DRILL_STALE",
    "RECOVERY_DRILL_SLOW",
    "WEB_PROXY_UNHEALTHY"
  ]);
  assert.equal(report.healthy, false);
  assert.ok(!JSON.stringify(report).includes("fixture failure"));
});
