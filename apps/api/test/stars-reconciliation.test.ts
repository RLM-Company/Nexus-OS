import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";

const migrations = fileURLToPath(new URL("../../../packages/db/migrations", import.meta.url));

it("appends Stars without altering the technical migration history on upgrade", async () => {
  const temp = mkdtempSync(join(tmpdir(), "kosmora-stars-rehearsal-"));
  const db = openDatabase(":memory:");
  try {
    cpSync(migrations, temp, { recursive: true });
    const journalPath = join(temp, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number; tag: string; when: number }>;
    };
    const starsIndex = journal.entries.findIndex((entry) => entry.tag === "0129_stars_team_canvas");
    expect(starsIndex).toBeGreaterThan(0);
    expect(journal.entries[starsIndex]).toMatchObject({
      idx: 129,
      tag: "0129_stars_team_canvas"
    });
    const appended = journal.entries.slice(starsIndex);
    journal.entries = journal.entries.slice(0, starsIndex);
    writeFileSync(journalPath, JSON.stringify(journal));
    await runMigrations(db, temp);
    const history = () =>
      db.sqlite
        .prepare("SELECT hash,created_at FROM __drizzle_migrations ORDER BY created_at,rowid")
        .all();
    const before = history();
    expect(before).toHaveLength(journal.entries.length);
    const table = (name: string) =>
      db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name=?").get(name);
    expect(table("stars_team_canvas")).toBeUndefined();
    expect(table("kosmora_spend_admissions")).toBeDefined();
    expect(table("kosmora_custom_connector_grants")).toBeDefined();
    await runMigrations(db);
    const after = history();
    expect(after).toHaveLength(before.length + appended.length);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length).map((row) => row.created_at)).toEqual(
      appended.map((entry) => entry.when)
    );
    expect(table("stars_team_canvas")).toBeDefined();
    expect(table("kosmora_spend_admissions")).toBeDefined();
    expect(table("kosmora_custom_connector_grants")).toBeDefined();
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    await runMigrations(db);
    expect(history()).toEqual(after);
  } finally {
    db.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
