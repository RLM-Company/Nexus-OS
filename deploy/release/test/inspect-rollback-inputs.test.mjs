import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createBackup } from "../../alpha/sqlite-backup.mjs";
import { inspectRollbackInputs } from "../inspect-rollback-inputs.mjs";

test("rollback checks two verified snapshots without switching or deleting data", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-rollback-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "fixture.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE fixture(id INTEGER PRIMARY KEY); INSERT INTO fixture VALUES(1)");
  db.close();
  const before = await createBackup(file, join(root, "before"));
  const changed = new DatabaseSync(file);
  changed.exec("INSERT INTO fixture VALUES(2)");
  changed.close();
  const forward = await createBackup(file, join(root, "forward"));
  const input = {
    previousCommit: "a".repeat(40),
    candidateCommit: "b".repeat(40),
    previousDigest: "sha256:" + "a".repeat(64),
    candidateDigest: "sha256:" + "b".repeat(64),
    beforeManifest: before.manifestPath,
    forwardManifest: forward.manifestPath,
    expectedBeforeSha256: before.sha256,
    expectedForwardSha256: forward.sha256
  };
  const report = await inspectRollbackInputs(input);
  assert.equal(report.snapshots_verified, true);
  assert.equal(report.rollback_authorized, false);
  assert.equal(report.rollback_executed, false);
  assert.equal(report.schema_compatibility_verified, false);
  assert.notEqual(report.before_sha256, report.forward_sha256);
  await assert.rejects(
    inspectRollbackInputs({ ...input, forwardManifest: before.manifestPath }),
    /ROLLBACK_SNAPSHOT_MISMATCH/
  );
  await assert.rejects(
    inspectRollbackInputs({ ...input, expectedForwardSha256: "0".repeat(64) }),
    /ROLLBACK_SNAPSHOT_MISMATCH/
  );
  const read = new DatabaseSync(file, { readOnly: true });
  try {
    assert.equal(read.prepare("SELECT COUNT(*) n FROM fixture").get().n, 2);
  } finally {
    read.close();
  }
});
