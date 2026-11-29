import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { openDatabase, ProjectStore, runMigrations } from "../src/index.js";
it("upgrades the deployed pre-OAuth schema, preserves projects and cascades account deletion", async () => {
  const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
  const journal = JSON.parse(readFileSync(join(migrations, "meta/_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  expect(journal.entries.find((entry) => entry.idx === 84)?.tag).toBe("0084_service_accounts");
  const folder = mkdtempSync(join(tmpdir(), "kosmora-service-upgrade-")),
    previous = join(folder, "migrations"),
    path = join(folder, "state.db");
  let db = openDatabase(path);
  try {
    cpSync(migrations, previous, { recursive: true });
    writeFileSync(
      join(previous, "meta/_journal.json"),
      JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx <= 83) })
    );
    await runMigrations(db, previous);
    const project = new ProjectStore(db.sqlite).createEmptyProject(
      "retained-00123",
      "Сохранить 00123",
      "fixture-owner",
      "ACTIVE"
    );
    expect(
      db.sqlite
        .prepare("SELECT name FROM sqlite_schema WHERE name='kosmora_service_accounts'")
        .get()
    ).toBeUndefined();
    await runMigrations(db);
    expect(new ProjectStore(db.sqlite).getProject(project.id, "fixture-owner")).toEqual(project);
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_service_accounts(owner_id,project_id,service,updated_at) VALUES(?,?,?,?)"
      )
      .run("fixture-owner", project.id, "gmail", "2026-11-29T00:00:00.000Z");
    expect(
      db.sqlite
        .prepare(
          "SELECT status,chat_enabled,revision,grant_ciphertext FROM kosmora_service_accounts"
        )
        .get()
    ).toEqual({ status: "disconnected", chat_enabled: 0, revision: 0, grant_ciphertext: null });
    const ledger = db.sqlite.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all();
    await runMigrations(db);
    expect(db.sqlite.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all()).toEqual(
      ledger
    );
    db.close();
    db = openDatabase(path);
    expect(
      db.sqlite.prepare("SELECT COUNT(*) count FROM kosmora_service_accounts").get()?.count
    ).toBe(1);
    expect(() =>
      db.sqlite.prepare("UPDATE kosmora_service_accounts SET chat_enabled=2").run()
    ).toThrow();
    db.sqlite.prepare("DELETE FROM projects WHERE id=?").run(project.id);
    expect(
      db.sqlite.prepare("SELECT COUNT(*) count FROM kosmora_service_accounts").get()?.count
    ).toBe(0);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  } finally {
    db.close();
    if (
      !resolve(folder).startsWith(resolve(tmpdir()) + sep) ||
      !folder.includes("kosmora-service-upgrade-")
    )
      throw Error("Unexpected fixture path");
    rmSync(folder, { recursive: true, force: true });
  }
});
