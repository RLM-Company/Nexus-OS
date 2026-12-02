import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { GeneralChatStore, openDatabase, runMigrations } from "../src/index.js";

it("upgrades an existing chat variant and can fork it once without creating a run", async () => {
  const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
  const scratch = mkdtempSync(join(tmpdir(), "chat-fork-upgrade-"));
  const db = openDatabase(join(scratch, "before-fork.db"));
  try {
    const previous = join(scratch, "previous");
    cpSync(migrations, previous, { recursive: true });
    const journalPath = join(previous, "meta/_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    const forkMigration = journal.entries.find(({ tag }) => tag.endsWith("_chat_branch_fork"));
    expect(forkMigration).toBeDefined();
    writeFileSync(
      journalPath,
      JSON.stringify({
        ...journal,
        entries: journal.entries.filter(({ idx }) => idx < forkMigration!.idx)
      })
    );
    await runMigrations(db, previous);
    const owner = "chat-upgrade-owner";
    const store = new GeneralChatStore(db.sqlite);
    const original = store.createChat("Прежний запрос", randomUUID(), owner);
    store.cancelRun(original.run.id, owner);
    const variant = store.createChatBranch(original.chat.id, owner, {
      kind: "edit",
      message_id: original.userMessage.id,
      client_branch_id: randomUUID(),
      content: "Прежний вариант"
    })!;
    const answer = store.startAssistantMessage(variant.run.id, owner)!;
    store.appendAssistantDelta(answer.id, "Ответ из старой базы");
    store.reserveModelUsage(
      variant.run.id,
      {
        attempt: 1,
        registry_version: "fixture",
        provider_id: "mock",
        model_id: "fixture",
        estimated_input_tokens: 20,
        max_output_tokens: 40,
        estimated_cost: null
      },
      owner
    );
    store.completeRun(
      variant.run.id,
      "mock",
      "fixture",
      { inputTokens: 4, outputTokens: 5 },
      {
        attempt: 1,
        calculatedCost: null
      }
    );
    const row = () =>
      db.sqlite.prepare("SELECT rowid, * FROM chat_branches WHERE chat_id=?").get(variant.chat.id);
    const saved = row();
    const historical = store.listMessages(variant.chat.id, owner);
    expect(saved).toMatchObject({ chat_id: variant.chat.id, kind: "edit" });
    await runMigrations(db);
    const applied = db.sqlite.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all();
    await runMigrations(db);
    expect(db.sqlite.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all()).toEqual(
      applied
    );
    expect(row()).toEqual(saved);
    expect(store.listMessages(variant.chat.id, owner)).toEqual(historical);
    const input = { kind: "fork" as const, message_id: answer.id, client_branch_id: randomUUID() };
    expect(store.createChatBranch(variant.chat.id, owner, input)?.duplicate).toBe(false);
    expect(store.createChatBranch(variant.chat.id, owner, input)?.duplicate).toBe(true);
    expect(store.listChatBranches(input.client_branch_id, owner)?.fork_origin).toEqual({
      chat_id: variant.chat.id,
      message_id: answer.id
    });
    expect(
      db.sqlite
        .prepare("SELECT COUNT(*) AS n FROM general_chat_runs WHERE chat_id=?")
        .get(input.client_branch_id)
    ).toEqual({ n: 0 });
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
    rmSync(scratch, { recursive: true, force: true });
  }
});
