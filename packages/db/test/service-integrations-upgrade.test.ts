import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { openDatabase, PolicyStore, ProjectStore, runMigrations } from "../src/index.js";

const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
const ledger = "meta/_journal.json";
const journal = JSON.parse(readFileSync(join(migrations, ledger), "utf8")) as {
  entries: { idx: number; tag: string; when: number; version: string; breakpoints: boolean }[];
};

it.each([null, 84, 86])(
  "applies the service migration on schema %s and converges after replay",
  async (from) => {
    const temp = mkdtempSync(join(tmpdir(), "service-proposed-migration-"));
    const db = openDatabase(join(temp, "test.db"));
    const before = join(temp, "before");
    const owner = "fixture-owner";
    try {
      let existingProject = "";
      if (from !== null) {
        cpSync(migrations, before, { recursive: true });
        writeFileSync(
          join(before, ledger),
          JSON.stringify({
            ...journal,
            entries: journal.entries.filter((entry) => entry.idx <= from)
          })
        );
        await runMigrations(db, before);
        existingProject = new ProjectStore(db.sqlite).createProject("Retained", "fixture", owner)
          .project.id;
        db.sqlite
          .prepare(
            `INSERT INTO kosmora_service_accounts
        (owner_id,project_id,service,grant_ciphertext,updated_at)
        VALUES (?,?,'gmail','fixture-sealed-grant','2026-12-01T00:00:00Z')`
          )
          .run(owner, existingProject);
      }
      const installed = () =>
        db.sqlite.prepare("SELECT hash,created_at FROM __drizzle_migrations ORDER BY id").all();
      await runMigrations(db);
      const first = installed();
      expect(first).toHaveLength(journal.entries.length);
      await runMigrations(db);
      expect(installed()).toEqual(first);
      expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      const project =
        existingProject ||
        new ProjectStore(db.sqlite).createProject("Clean", "new", owner).project.id;
      const policy = new PolicyStore(db.sqlite);
      policy.setMcpConnection(project, owner, false);
      expect(policy.getMcpConnection(project, owner)).toEqual({ enabled: 0, generation: 1 });
      if (existingProject)
        expect(
          db.sqlite
            .prepare("SELECT grant_ciphertext FROM kosmora_service_accounts WHERE project_id=?")
            .get(existingProject)
        ).toEqual({ grant_ciphertext: "fixture-sealed-grant" });
      db.sqlite.prepare("DELETE FROM projects WHERE id=?").run(project);
      expect(policy.getMcpConnection(project, owner)).toBeUndefined();
    } finally {
      db.close();
      rmSync(temp, { recursive: true, force: true });
    }
  }
);
