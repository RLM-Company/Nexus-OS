import { createHash, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  GeneralChatStore,
  ManagerWorkStore,
  openDatabase,
  ProjectMembershipStore,
  ProjectStore,
  runMigrations
} from "../src/index.js";

const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
const ledger = "meta/_journal.json";
const journal = JSON.parse(readFileSync(join(migrations, ledger), "utf8")) as {
  entries: { idx: number; tag: string; when: number }[];
};
const owner = "fixture-owner";
const viewer = "fixture-viewer";
const projectId = "fixture-project";
const filename = "result.csv";
const content = "item,total\n00123,19700\n";
const retainedTables = [
  "general_chats",
  "general_chat_messages",
  "chat_branches",
  "manager_work",
  "manager_work_files",
  "kosmora_service_accounts",
  "project_members"
];

function readSnapshot(file: string) {
  // Read SQLite independently of the migrator and the product stores.
  const reader = new DatabaseSync(file, { readOnly: true });
  try {
    expect(reader.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(reader.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    return retainedTables.map((table) =>
      reader.prepare(`SELECT rowid, * FROM ${table} ORDER BY rowid`).all()
    );
  } finally {
    reader.close();
  }
}

function seed(db: DatabaseSync) {
  new ProjectStore(db).createEmptyProject(projectId, "Проект 00123", owner, "ACTIVE");
  const membership = new ProjectMembershipStore(db);
  membership.invite(projectId, owner, { account_id: viewer, role: "viewer" });
  membership.accept(projectId, viewer);

  const chats = new GeneralChatStore(db);
  const personal = chats.createChat("Личный запрос", randomUUID(), owner);
  chats.cancelRun(personal.run.id, owner);
  const project = chats.createChat("Запрос проекта", randomUUID(), owner);
  chats.cancelRun(project.run.id, owner);
  chats.updateChat(project.chat.id, owner, { project_id: projectId, confidential: true });
  const variant = chats.createChatBranch(personal.chat.id, owner, {
    kind: "edit",
    client_branch_id: randomUUID(),
    message_id: personal.userMessage.id,
    content: "Вариант запроса"
  })!;
  chats.cancelRun(variant.run.id, owner);

  const work = new ManagerWorkStore(db);
  const queued = work.create(projectId, owner, owner, {
    client_request_id: randomUUID(),
    goal: "Выпустить проверяемый результат",
    worker_role: "analyst"
  })!;
  const draft = { files: [{ name: filename, content }] };
  const publishing = work.save({ ...queued, stage: "publish", status: "running", draft });
  expect(work.publish(publishing.id, owner, draft)).toEqual([filename]);
  work.save({ ...publishing, status: "completed" });
  db.prepare(
    `INSERT INTO kosmora_service_accounts
     (owner_id,project_id,service,revision,connection_id,grant_ciphertext,grant_version,status,updated_at)
     VALUES (?,?,'gmail',3,'fixture-connection','fixture-sealed-grant',2,'connected','2026-12-01T00:00:00Z')`
  ).run(owner, projectId);
  return {
    personal: personal.chat.id,
    project: project.chat.id,
    variant: variant.chat.id,
    work: publishing.id
  };
}

it.each([null, 84, 86, 87, 88])("converges and preserves data from schema %s", async (from) => {
  const temp = mkdtempSync(join(tmpdir(), "kosmora-closure-upgrade-"));
  const file = join(temp, "candidate.db");
  const backup = join(temp, "backup.db");
  const restored = join(temp, "restored.db");
  const db = openDatabase(file);
  try {
    const previous = join(temp, "migrations");
    if (from !== null) {
      cpSync(migrations, previous, { recursive: true });
      writeFileSync(
        join(previous, ledger),
        JSON.stringify({ ...journal, entries: journal.entries.filter(({ idx }) => idx <= from) })
      );
      await runMigrations(db, previous);
    } else {
      await runMigrations(db);
    }
    const ids = seed(db.sqlite);
    const before = readSnapshot(file);
    db.sqlite.prepare("VACUUM INTO ?").run(backup);

    const installed = () =>
      db.sqlite.prepare("SELECT hash, created_at FROM __drizzle_migrations ORDER BY id").all();
    const previousLedger = installed();
    await runMigrations(db);
    const currentLedger = installed();
    expect(currentLedger).toHaveLength(journal.entries.length);
    expect(new Set(journal.entries.map(({ tag }) => tag)).size).toBe(journal.entries.length);
    expect(new Set(journal.entries.map(({ idx }) => idx)).size).toBe(journal.entries.length);
    expect(journal.entries.map(({ when }) => when)).toEqual(
      [...new Set(journal.entries.map(({ when }) => when))].sort((a, b) => a - b)
    );
    await runMigrations(db);
    expect(installed()).toEqual(currentLedger);
    expect(readSnapshot(file)).toEqual(before);

    const chats = new GeneralChatStore(db.sqlite);
    expect(chats.getChat(ids.project, owner)).toMatchObject({
      project_id: projectId,
      confidential: true
    });
    expect(chats.getChat(ids.personal, viewer)).toBeNull();
    expect(chats.listChatBranches(ids.variant, owner)?.root_chat_id).toBe(ids.personal);
    expect(new ProjectMembershipStore(db.sqlite).members(projectId, viewer).members).toContainEqual(
      expect.objectContaining({ account_id: viewer, role: "viewer", status: "active" })
    );
    const downloaded = new ManagerWorkStore(db.sqlite).file(ids.work, owner, filename);
    expect(
      createHash("sha256")
        .update(downloaded ?? "")
        .digest("hex")
    ).toBe(createHash("sha256").update(content).digest("hex"));

    cpSync(backup, restored);
    expect(readSnapshot(restored)).toEqual(before);
    const restoredDatabase = new DatabaseSync(restored, { readOnly: true });
    try {
      expect(
        restoredDatabase
          .prepare("SELECT hash, created_at FROM __drizzle_migrations ORDER BY id")
          .all()
      ).toEqual(previousLedger);
    } finally {
      restoredDatabase.close();
    }
  } finally {
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
