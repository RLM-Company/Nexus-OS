import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createContinuityBackup,
  restoreContinuityBackup,
  verifyContinuityBackup
} from "../continuity-backup.mjs";

const name = (path) => new URL(`../../../packages/db/migrations/${path}`, import.meta.url);
const cli = fileURLToPath(new URL("../continuity-backup.mjs", import.meta.url));
const exec = (...args) => {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf-8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const fixture = (t) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-continuity-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const database = join(root, "live.db");
  const artifacts = join(root, "artifact-source");
  const parent = join(root, "output");
  mkdirSync(parent);
  mkdirSync(join(artifacts, "docs"), { recursive: true });
  mkdirSync(join(artifacts, "preserved-empty-directory"));
  const html = Buffer.from("<!doctype html><html><body>Verified artifact</body></html>", "utf-8");
  writeFileSync(join(artifacts, "docs", "result.html"), html);
  const db = new DatabaseSync(database);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    for (const migration of [
      "0001_complex_wendigo.sql",
      "0019_manager_work.sql",
      "0026_work_runtime.sql"
    ])
      db.exec(readFileSync(name(migration), "utf-8"));
    db.exec(`
      PRAGMA user_version = 17;
      CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash TEXT NOT NULL, created_at INTEGER);
      INSERT INTO __drizzle_migrations VALUES (1, 'migration-fixture', 100);
      INSERT INTO projects VALUES ('project-1', 'owner-1', 'Continuity', 'ACTIVE', 'now', 'now');
      INSERT INTO manager_work VALUES ('work-1', 'project-1', 'owner-1', 'request-1', 2, '{"status":"finished"}');
    `);
    db.prepare(
      "INSERT INTO work_artifact_versions VALUES ('artifact-1', 'project-1', 'work-1', 'result.html', 1, ?, ?, ?, 1, 'now')"
    ).run(html.toString("utf-8"), createHash("sha256").update(html).digest("hex"), html.length);
  } finally {
    db.close();
  }
  return { database, artifacts, parent, offline: true, html };
};

test("CLI creates, verifies and restores to a new path with real Kosmora project, task and files", async (t) => {
  const f = fixture(t);
  const bundle = exec("create", "--offline", f.database, f.artifacts, f.parent);
  assert.equal(exec("verify", bundle), "Continuity bundle verified");
  const { manifest } = await verifyContinuityBackup(bundle);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.schema.sqlite_user_version, 17);
  assert.equal(manifest.schema.latest_migration.hash, "migration-fixture");
  assert.equal(manifest.requirements.encrypted_features_may_require_original_external_keys, true);
  const updated = new DatabaseSync(f.database);
  updated.exec("UPDATE projects SET title = 'After snapshot'");
  updated.close();
  writeFileSync(join(f.artifacts, "docs", "result.html"), "After snapshot");
  const restored = exec("restore", bundle, f.parent);
  const output = join(restored, "cosmora.db");
  assert.notEqual(output, f.database);
  const db = new DatabaseSync(output, { readOnly: true });
  try {
    const row = db
      .prepare(
        `SELECT p.title, p.owner_id, w.state_json, a.content, a.sha256
      FROM projects p JOIN manager_work w ON w.project_id = p.id
      JOIN work_artifact_versions a ON a.work_id = w.id`
      )
      .get();
    assert.equal(row.title, "Continuity");
    assert.equal(row.owner_id, "owner-1");
    assert.equal(JSON.parse(row.state_json).status, "finished");
    const file = join(restored, "artifacts", "docs", "result.html");
    const restoredBytes = readFileSync(file);
    assert.deepEqual(restoredBytes, f.html);
    assert.match(restoredBytes.toString("utf-8"), /<body>Verified artifact<\/body>/u);
    assert.equal(row.content, restoredBytes.toString("utf-8"));
    assert.equal(row.sha256, createHash("sha256").update(restoredBytes).digest("hex"));
    assert.ok(existsSync(join(restored, "artifacts", "preserved-empty-directory")));
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.ok(existsSync(join(restored, "restore-complete.json")));
    if (process.platform !== "win32") {
      assert.equal(statSync(restored).mode & 0o777, 0o700);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(statSync(output).mode & 0o777, 0o600);
    }
  } finally {
    db.close();
  }
  assert.equal(readFileSync(join(f.artifacts, "docs", "result.html"), "utf-8"), "After snapshot");
});

test("creation refuses non-offline mode, overlapping roots and unfinished files", async (t) => {
  const f = fixture(t);
  await assert.rejects(createContinuityBackup({ ...f, offline: false }), /Stop all local writers/u);
  await assert.rejects(createContinuityBackup({ ...f, parent: f.artifacts }), /separate SQLite/u);
  writeFileSync(join(f.artifacts, "docs", "unfinished.partial"), "");
  await assert.rejects(createContinuityBackup(f), /unfinished file/u);
  assert.deepEqual(readdirSync(f.parent), []);
});

test("tampered file or manifest traversal fails before publishing any restore", async (t) => {
  const f = fixture(t);
  const { directory, manifestPath } = await createContinuityBackup(f);
  const index = readFileSync(manifestPath, "utf-8");
  const manifest = JSON.parse(index);
  manifest.artifacts[0].key = "../unintended";
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await assert.rejects(
    restoreContinuityBackup({ bundle: directory, parent: f.parent }),
    /inventory mismatch/u
  );
  writeFileSync(manifestPath, index);
  writeFileSync(
    join(directory, "artifacts", "docs", "result.html"),
    Buffer.alloc(f.html.length, 0x41)
  );
  await assert.rejects(
    restoreContinuityBackup({ bundle: directory, parent: f.parent }),
    /checksum mismatch/u
  );
  assert.deepEqual(readdirSync(f.parent), [directory.split(/[/\\]/u).at(-1)]);
});

test(
  "symlinks and extra artifacts cannot be added to a verified bundle",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = fixture(t);
    const sourceLink = join(f.artifacts, "link");
    symlinkSync(f.database, sourceLink);
    await assert.rejects(createContinuityBackup(f), /symlink/u);
    rmSync(sourceLink);
    const { directory } = await createContinuityBackup(f);
    const nested = join(directory, "artifacts");
    symlinkSync(f.database, join(nested, "link"));
    await assert.rejects(verifyContinuityBackup(directory), /symlink/u);
    rmSync(join(nested, "link"));
    writeFileSync(join(nested, "extra"), "unlisted");
    await assert.rejects(verifyContinuityBackup(directory), /inventory mismatch/u);
  }
);

test("independently pinned manifest is required for a trusted recovery receipt", async (t) => {
  const f = fixture(t);
  const created = await createContinuityBackup(f);
  assert.match(created.manifestSha256, /^[a-f0-9]{64}$/u);
  const restored = await restoreContinuityBackup({
    bundle: created.directory,
    parent: f.parent,
    expectedManifestSha256: created.manifestSha256
  });
  const receipt = JSON.parse(
    readFileSync(join(restored.directory, "restore-complete.json"), "utf8")
  );
  assert.equal(receipt.independently_pinned, true);
  assert.equal(receipt.production_promotion_authorized, false);
  await assert.rejects(
    restoreContinuityBackup({
      bundle: created.directory,
      parent: f.parent,
      expectedManifestSha256: "0".repeat(64)
    }),
    /trust anchor mismatch/u
  );
});

test("trusted manifest digest is checked against the exact bytes before inventory access", async (t) => {
  const f = fixture(t);
  const created = await createContinuityBackup(f);
  const original = readFileSync(created.manifestPath);
  const verified = await verifyContinuityBackup(created.directory, created.manifestSha256);
  assert.equal(verified.manifestSha256, createHash("sha256").update(original).digest("hex"));
  // Same JSON values, different bytes: a trusted digest binds the serialization.
  writeFileSync(created.manifestPath, Buffer.concat([original, Buffer.from("\n")]));
  await assert.rejects(
    verifyContinuityBackup(created.directory, created.manifestSha256),
    /trust anchor mismatch/u
  );
  // A malformed index must also fail the trust check before parsing.
  writeFileSync(created.manifestPath, "not json");
  await assert.rejects(
    restoreContinuityBackup({
      bundle: created.directory,
      parent: f.parent,
      expectedManifestSha256: created.manifestSha256
    }),
    /trust anchor mismatch/u
  );
  assert.equal(readdirSync(f.parent).length, 1);
});

test("trusted root index binds the nested SQLite manifest and database bytes", async (t) => {
  const f = fixture(t);
  const created = await createContinuityBackup(f);
  const index = JSON.parse(readFileSync(created.manifestPath, "utf8"));
  const nested = join(created.directory, index.sqlite_manifest);
  const database = nested.slice(0, -5);
  const writer = new DatabaseSync(database);
  try {
    writer.exec("UPDATE projects SET title = 'Untrusted replacement'");
  } finally {
    writer.close();
  }
  const sqlite = JSON.parse(readFileSync(nested, "utf8"));
  const bytes = readFileSync(database);
  sqlite.bytes = bytes.length;
  sqlite.sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(nested, JSON.stringify(sqlite));
  await assert.rejects(
    verifyContinuityBackup(created.directory, created.manifestSha256),
    /SQLite backup manifest checksum mismatch/u
  );
  assert.equal(readdirSync(f.parent).length, 1);
});

test("legacy root index cannot certify independently pinned recovery", async (t) => {
  const f = fixture(t);
  const created = await createContinuityBackup(f);
  const index = JSON.parse(readFileSync(created.manifestPath, "utf8"));
  delete index.sqlite_manifest_sha256;
  const legacy = JSON.stringify(index);
  writeFileSync(created.manifestPath, legacy);
  await verifyContinuityBackup(created.directory);
  await assert.rejects(
    verifyContinuityBackup(created.directory, createHash("sha256").update(legacy).digest("hex")),
    /Continuity SQLite manifest trust anchor missing or invalid/u
  );
});
