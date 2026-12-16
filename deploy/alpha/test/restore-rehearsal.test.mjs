import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createBackup, verifyBackup } from "../sqlite-backup.mjs";
import {
  prepareRecoveryCopy,
  recoveryEnvironment,
  seedInterruptedChats,
  checkInterruptedChats
} from "../restore-rehearsal.mjs";

const fixture = async (t, orphan = false) => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-restore-rehearsal-"));
  const source = join(root, "source.db");
  const db = new DatabaseSync(source);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE parent(id INTEGER PRIMARY KEY); CREATE TABLE child(id INTEGER PRIMARY KEY,parent_id INTEGER REFERENCES parent(id)); INSERT INTO parent VALUES(1); INSERT INTO child VALUES(1,1);"
  );
  if (orphan) db.exec("PRAGMA foreign_keys=OFF; INSERT INTO child VALUES(2,999);");
  t.after(() => {
    db.close();
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    assert.ok(root.split(/[\\/]/).at(-1).startsWith("kosmora-restore-rehearsal-"));
    rmSync(root, { recursive: true, force: true });
  });
  const snapshot = await createBackup(source, join(root, "backups"));
  return { root, db, source, snapshot, output: join(root, "recovery") };
};

test("preparation restores verified committed WAL into a new independent copy", async (t) => {
  const f = await fixture(t);
  f.db.exec("INSERT INTO parent VALUES(2)");
  const before = readFileSync(f.source);
  const copy = await prepareRecoveryCopy(f.snapshot.manifestPath, f.output);
  const restored = new DatabaseSync(copy.database, { readOnly: true });
  try {
    assert.equal(restored.prepare("SELECT count(*) n FROM parent").get().n, 1);
  } finally {
    restored.close();
  }
  assert.equal(f.db.prepare("SELECT count(*) n FROM parent").get().n, 2);
  assert.deepEqual(readFileSync(f.source), before);
  assert.equal(copy.snapshot.sha256, f.snapshot.sha256);
  assert.notEqual(copy.database, f.source);
  for (const suffix of ["-wal", "-shm", "-journal"])
    assert.equal(existsSync(copy.original + suffix), false);
  assert.equal((await verifyBackup(f.snapshot.manifestPath)).sha256, f.snapshot.sha256);
});

test("logical foreign-key damage is rejected even when integrity_check says ok", async (t) => {
  const f = await fixture(t, true);
  assert.equal(f.db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  await assert.rejects(
    prepareRecoveryCopy(f.snapshot.manifestPath, f.output),
    /RECOVERY_FOREIGN_KEYS_INVALID/
  );
  assert.equal(existsSync(f.output), false);
});

test("existing output and overlapping backup directory cannot be overwritten", async (t) => {
  const f = await fixture(t);
  mkdirSync(f.output);
  const sentinel = join(f.output, "keep.txt");
  writeFileSync(sentinel, "preserve");
  await assert.rejects(
    prepareRecoveryCopy(f.snapshot.manifestPath, f.output),
    /RECOVERY_OUTPUT_EXISTS/
  );
  assert.equal(readFileSync(sentinel, "utf8"), "preserve");
  await assert.rejects(
    prepareRecoveryCopy(f.snapshot.manifestPath, join(f.root, "backups", "nested")),
    /RECOVERY_PATHS_OVERLAP/
  );
  assert.equal(existsSync(join(f.root, "backups", "nested")), false);
});

test("tampering is detected before any recovery output is created", async (t) => {
  const f = await fixture(t);
  const file = f.snapshot.manifestPath.slice(0, -5);
  const bytes = readFileSync(file);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(file, bytes);
  await assert.rejects(prepareRecoveryCopy(f.snapshot.manifestPath, f.output), /checksum mismatch/);
  assert.equal(existsSync(f.output), false);
});

test(
  "symlink output and manifest cannot redirect a recovery",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = await fixture(t);
    symlinkSync(dirname(f.snapshot.manifestPath), f.output);
    await assert.rejects(
      prepareRecoveryCopy(f.snapshot.manifestPath, f.output),
      /RECOVERY_OUTPUT_EXISTS/
    );
    const link = join(f.root, "manifest-link.json");
    symlinkSync(f.snapshot.manifestPath, link);
    await assert.rejects(
      prepareRecoveryCopy(link, join(f.root, "other")),
      /RECOVERY_MANIFEST_NOT_REGULAR/
    );
  }
);

test("recovery child cannot inherit providers, tokens, executors, preload or proxy configuration", () => {
  const poisoned = {
    PATH: "/bin",
    MODEL_API_KEY: "private-marker",
    NODE_OPTIONS: "--import malicious",
    MODEL_PROVIDER: "live",
    HTTP_PROXY: "https://external",
    COSMORA_OWNER_SESSION_TOKEN: "private-marker",
    KOSMORA_CODE_EXECUTOR_URL: "https://external",
    KOSMORA_MEDIA_PAID_ENABLED: "true",
    RUNTIME_EMERGENCY_STOP: "false"
  };
  const env = recoveryEnvironment("/private/clone.db", 3189, "/private", poisoned);
  assert.equal(env.PATH, "/bin");
  assert.equal(env.MODEL_PROVIDER, "mock");
  assert.equal(env.RUNTIME_EMERGENCY_STOP, "true");
  assert.equal(env.KOSMORA_AUTOMATION_TICK_MS, "0");
  assert.equal(env.KOSMORA_MEDIA_PAID_ENABLED, "false");
  for (const key of [
    "MODEL_API_KEY",
    "HTTP_PROXY",
    "COSMORA_OWNER_SESSION_TOKEN",
    "KOSMORA_CODE_EXECUTOR_URL"
  ])
    assert.ok(!(key in env));
  assert.ok(!JSON.stringify(env).includes("private-marker"));
  assert.equal(env.API_HOST, "127.0.0.1");
});

test("queue probe rejects replay, lost interruption, generated content and duplicate answers", async (t) => {
  const f = await fixture(t);
  f.db.exec(
    readFileSync(
      new URL("../../../packages/db/migrations/0018_general_chats.sql", import.meta.url),
      "utf8"
    ).replaceAll("--> statement-breakpoint", "")
  );
  const cases = seedInterruptedChats(f.source, "synthetic-recovery-owner");
  assert.throws(() => checkInterruptedChats(f.source, cases), /RECOVERY_QUEUE_REPLAYED/);
  f.db.prepare("UPDATE general_chat_runs SET status='failed' WHERE id=?").run(cases[0].run);
  assert.throws(() => checkInterruptedChats(f.source, cases), /RECOVERY_INTERRUPTION_LOST/);
  f.db
    .prepare(
      "UPDATE general_chat_messages SET status='failed',error_code='INTERRUPTED_BY_RESTART' WHERE role='assistant' AND run_id=?"
    )
    .run(cases[0].run);
  assert.equal(checkInterruptedChats(f.source, cases).automatic_replay, false);
  f.db.prepare("UPDATE general_chat_runs SET status='failed' WHERE id=?").run(cases[1].run);
  f.db
    .prepare(
      "INSERT INTO general_chat_messages(id,chat_id,owner_id,role,content_type,content,status,run_id,error_code,created_at,updated_at) VALUES('blocked-queue',?,'synthetic-recovery-owner','assistant','text','','failed',?,'EMERGENCY_STOP','now','now')"
    )
    .run(cases[1].chat, cases[1].run);
  f.db
    .prepare(
      "UPDATE general_chat_messages SET content='unexpected model output' WHERE role='assistant' AND run_id=?"
    )
    .run(cases[1].run);
  assert.throws(() => checkInterruptedChats(f.source, cases), /RECOVERY_QUEUE_GENERATED_CONTENT/);
  f.db
    .prepare("UPDATE general_chat_messages SET content='' WHERE role='assistant' AND run_id=?")
    .run(cases[1].run);
  f.db
    .prepare(
      "INSERT INTO general_chat_messages(id,chat_id,owner_id,role,content_type,content,status,run_id,created_at,updated_at) VALUES('duplicate',?,'synthetic-recovery-owner','assistant','text','','pending',?,'now','now')"
    )
    .run(cases[1].chat, cases[1].run);
  assert.throws(() => checkInterruptedChats(f.source, cases), /RECOVERY_DUPLICATE_ASSISTANT/);
});
