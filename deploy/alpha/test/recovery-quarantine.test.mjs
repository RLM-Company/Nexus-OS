import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createContinuityBackup, restoreContinuityBackup } from "../continuity-backup.mjs";
import { quarantineRecovery } from "../recovery-quarantine.mjs";

const fixture = (t) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-quarantine-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, "live.db");
  const artifacts = join(root, "files");
  const parent = join(root, "output");
  mkdirSync(artifacts);
  mkdirSync(parent);
  writeFileSync(join(artifacts, "report.txt"), "fixture");
  const db = new DatabaseSync(database);
  try {
    db.exec(`
      CREATE TABLE identity_sessions(id TEXT PRIMARY KEY,status TEXT,revoked_at TEXT,revoked_by TEXT,revoke_reason TEXT);
      INSERT INTO identity_sessions(id,status) VALUES('a','active'),('b','revoked');
      CREATE TABLE emergency_stops(scope_key TEXT PRIMARY KEY,scope TEXT,project_id TEXT,active INTEGER,reason TEXT,activated_at TEXT,activated_by TEXT,cleared_at TEXT,cleared_by TEXT);
      CREATE TABLE auth_mfa_logins(id TEXT);
      CREATE TABLE auth_mfa_enrollments(id TEXT);
      CREATE TABLE auth_password_resets(id TEXT);
      CREATE TABLE kosmora_data_delete_challenges(id TEXT);
      CREATE TABLE historical_records(id TEXT);
      INSERT INTO historical_records VALUES('retained');
      INSERT INTO auth_mfa_logins VALUES('pending');
      INSERT INTO auth_mfa_enrollments VALUES('pending');
      INSERT INTO auth_password_resets VALUES('pending');
      INSERT INTO kosmora_data_delete_challenges VALUES('pending');
    `);
  } finally {
    db.close();
  }
  return { database, artifacts, parent, offline: true };
};

test("quarantines only a pinned restored copy; original sessions and proofs remain unchanged", async (t) => {
  const f = fixture(t);
  const created = await createContinuityBackup(f);
  const unpinned = await restoreContinuityBackup({ bundle: created.directory, parent: f.parent });
  assert.throws(() => quarantineRecovery(unpinned.directory), /RECOVERY_TRUST_ANCHOR_REQUIRED/u);
  const pinned = await restoreContinuityBackup({
    bundle: created.directory,
    parent: f.parent,
    expectedManifestSha256: created.manifestSha256
  });
  const result = quarantineRecovery(pinned.directory);
  assert.equal(result.revoked_sessions, 1);
  assert.equal(result.process_stop, true);
  assert.equal(result.production_promotion_authorized, false);
  assert.equal(result.external_services_authorized, false);
  assert.equal(result.requires_current_deletion_and_effect_reconciliation, true);
  assert.ok(existsSync(join(pinned.directory, "quarantine-complete.json")));
  assert.throws(() => quarantineRecovery(pinned.directory), /RECOVERY_COPY_REQUIRED/u);
  const copy = new DatabaseSync(pinned.databasePath, { readOnly: true });
  const live = new DatabaseSync(f.database, { readOnly: true });
  try {
    assert.equal(
      copy.prepare("SELECT COUNT(*) n FROM identity_sessions WHERE status='active'").get().n,
      0
    );
    assert.equal(
      live.prepare("SELECT COUNT(*) n FROM identity_sessions WHERE status='active'").get().n,
      1
    );
    assert.equal(
      copy.prepare("SELECT active FROM emergency_stops WHERE scope_key='process'").get().active,
      1
    );
    assert.equal(live.prepare("SELECT COUNT(*) n FROM emergency_stops").get().n, 0);
    for (const table of [
      "auth_mfa_logins",
      "auth_mfa_enrollments",
      "auth_password_resets",
      "kosmora_data_delete_challenges"
    ]) {
      assert.equal(copy.prepare("SELECT COUNT(*) n FROM " + table).get().n, 0);
      assert.equal(live.prepare("SELECT COUNT(*) n FROM " + table).get().n, 1);
    }
    assert.equal(copy.prepare("SELECT id FROM historical_records").get().id, "retained");
    assert.equal(readFileSync(join(pinned.artifactDirectory, "report.txt"), "utf8"), "fixture");
  } finally {
    copy.close();
    live.close();
  }
});

test("rolls back quarantine when a required proof table is absent", async (t) => {
  const f = fixture(t);
  const created = await createContinuityBackup(f);
  const pinned = await restoreContinuityBackup({
    bundle: created.directory,
    parent: f.parent,
    expectedManifestSha256: created.manifestSha256
  });
  const db = new DatabaseSync(pinned.databasePath);
  try {
    db.exec("DROP TABLE auth_mfa_logins");
    assert.throws(() => quarantineRecovery(pinned.directory), /no such table/u);
    assert.equal(
      db.prepare("SELECT COUNT(*) n FROM identity_sessions WHERE status='active'").get().n,
      1
    );
    assert.ok(!existsSync(join(pinned.directory, "quarantine-complete.json")));
  } finally {
    db.close();
  }
});
