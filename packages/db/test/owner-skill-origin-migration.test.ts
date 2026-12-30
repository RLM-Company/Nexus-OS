import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { OwnerSkillStore, openDatabase, runMigrations } from "../src/index.js";

it("upgrades pre-origin skills in place without inventing evidence or duplicating versions", async () => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-skill-upgrade-"));
  const path = join(root, "state.db");
  let db = openDatabase(path);
  try {
    const source = fileURLToPath(new URL("../migrations/", import.meta.url));
    const old = join(root, "baseline");
    mkdirSync(join(old, "meta"), { recursive: true });
    const journal = JSON.parse(readFileSync(join(source, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    const entries = journal.entries.filter((e) => e.idx < 143);
    for (const e of entries) copyFileSync(join(source, e.tag + ".sql"), join(old, e.tag + ".sql"));
    writeFileSync(join(old, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    await runMigrations(db, old);
    const skills = new OwnerSkillStore(db.sqlite);
    const receipt = crypto.randomUUID();
    const draft = {
      name: "План",
      summary: "Из опыта · два завершённых задания в одном чате.",
      instructions: "Составь план."
    };
    const { id } = skills.create("owner", draft, receipt);
    skills.update("owner", id, 1, { ...draft, instructions: "Проверь результат." });
    const before = skills.get("owner", id);
    await runMigrations(db);
    await runMigrations(db);
    db.close();
    db = openDatabase(path);
    const result = new OwnerSkillStore(db.sqlite);
    expect(result.get("owner", id)).toEqual(before);
    expect(result.creation("owner", receipt)?.id).toBe(id);
    expect(result.experienceOrigin("owner", id)).toBeUndefined();
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA integrity_check").get()).toMatchObject({
      integrity_check: "ok"
    });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
