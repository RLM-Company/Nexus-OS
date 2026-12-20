import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  createContinuityBackup,
  restoreContinuityBackup,
  verifyContinuityBackup
} from "../../alpha/continuity-backup.mjs";

test("isolated backup and restore preserve SQLite and external files across two copies", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-m-backup-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, "fixture.db");
  const artifacts = join(root, "artifacts");
  const parent = join(root, "backups");
  mkdirSync(artifacts);
  mkdirSync(parent);
  const db = new DatabaseSync(database);
  db.exec("CREATE TABLE fixture (id INTEGER PRIMARY KEY, content TEXT)");
  db.exec("INSERT INTO fixture VALUES (1,'before')");
  db.close();
  writeFileSync(join(artifacts, "report.txt"), "before");
  const created = await createContinuityBackup({ database, artifacts, parent, offline: true });
  const expectedManifestSha256 = created.manifestSha256;
  const before = await verifyContinuityBackup(created.directory, expectedManifestSha256);
  const first = await restoreContinuityBackup({
    bundle: created.directory,
    parent,
    expectedManifestSha256
  });
  const firstDb = new DatabaseSync(first.databasePath);
  firstDb.exec("UPDATE fixture SET content='after'");
  firstDb.close();
  writeFileSync(join(first.artifactDirectory, "report.txt"), "after");
  const second = await restoreContinuityBackup({
    bundle: created.directory,
    parent,
    expectedManifestSha256
  });
  assert.notEqual(first.directory, second.directory);
  const restored = new DatabaseSync(second.databasePath, { readOnly: true });
  try {
    assert.equal(restored.prepare("SELECT content FROM fixture").get().content, "before");
    assert.equal(restored.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  } finally {
    restored.close();
  }
  assert.equal(readFileSync(join(second.artifactDirectory, "report.txt"), "utf8"), "before");
  const after = await verifyContinuityBackup(created.directory, expectedManifestSha256);
  assert.equal(after.sqlite.sha256, before.sqlite.sha256);
  assert.equal(after.manifestSha256, before.manifestSha256);
  const receipt = JSON.parse(readFileSync(join(second.directory, "restore-complete.json"), "utf8"));
  assert.equal(receipt.independently_pinned, true);
  assert.equal(receipt.production_promotion_authorized, false);
});
