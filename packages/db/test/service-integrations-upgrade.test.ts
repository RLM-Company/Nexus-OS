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
      const project =
        existingProject ||
        new ProjectStore(db.sqlite).createProject("Clean", "new", owner).project.id;
      const policy = new PolicyStore(db.sqlite);
      policy.setMcpConnection(project, owner, false);
      if (!existingProject)
        db.sqlite
          .prepare(
            `INSERT INTO kosmora_service_accounts
            (owner_id,project_id,service,grant_ciphertext,updated_at)
            VALUES (?,?,'gmail','fixture-sealed-grant','2026-12-01T00:00:00Z')`
          )
          .run(owner, project);
      db.sqlite
        .prepare(
          `INSERT INTO kosmora_service_write_operations
          (id,owner_id,project_id,service,request_id,connection_id,owner_epoch,
           argument_version,arguments_json,snapshot_json,status,created_at,updated_at)
          VALUES ('op',?,?,'gmail','request','connection',1,2,'{}','{}','uncertain',
            '2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')`
        )
        .run(owner, project);
      const receipt = () =>
        db.sqlite
          .prepare("SELECT status,argument_version FROM kosmora_service_write_operations")
          .all();
      const grants = () =>
        db.sqlite
          .prepare("SELECT grant_ciphertext FROM kosmora_service_accounts WHERE project_id=?")
          .get(project);
      await runMigrations(db);
      expect(installed()).toEqual(first);
      expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(policy.getMcpConnection(project, owner)).toEqual({ enabled: 0, generation: 1 });
      expect(grants()).toEqual({ grant_ciphertext: "fixture-sealed-grant" });
      expect(receipt()).toEqual([{ status: "uncertain", argument_version: 2 }]);
      db.sqlite.prepare("DELETE FROM projects WHERE id=?").run(project);
      expect(policy.getMcpConnection(project, owner)).toBeUndefined();
      expect(grants()).toBeUndefined();
      expect(receipt()).toEqual([]);
    } finally {
      db.close();
      rmSync(temp, { recursive: true, force: true });
    }
  }
);

it.each(["complete", "incomplete"] as const)(
  "checks a %s published service schema before using the canonical chat fork timestamp",
  async (state) => {
    const temp = mkdtempSync(join(tmpdir(), "service-timestamp-collision-"));
    const db = openDatabase(join(temp, "preview.sqlite"));
    const clean = openDatabase(":memory:");
    try {
      const fork = journal.entries.find((entry) => entry.tag === "0087_chat_branch_fork")!;
      const service = journal.entries.find(
        (entry) => entry.tag === "0088_service_write_operations"
      )!;
      cpSync(migrations, temp + "/before", { recursive: true });
      const before = join(temp, "before");
      writeFileSync(
        join(before, ledger),
        JSON.stringify({
          ...journal,
          entries: [
            ...journal.entries.filter((entry) => entry.idx < fork.idx),
            { ...service, idx: fork.idx, when: fork.when }
          ]
        })
      );
      await runMigrations(db, before);
      const owner = "fixture-owner";
      const { project } = new ProjectStore(db.sqlite).createProject("Preview", "fixture", owner);
      db.sqlite
        .prepare(
          `INSERT INTO kosmora_service_accounts(owner_id,project_id,service,grant_ciphertext,updated_at)
         VALUES (?,?,'gmail','sealed-fixture','2026-12-01')`
        )
        .run(owner, project.id);
      db.sqlite
        .prepare(
          `INSERT INTO kosmora_service_write_operations
         (id,owner_id,project_id,service,request_id,connection_id,owner_epoch,
          argument_version,arguments_json,snapshot_json,status,created_at,updated_at)
         VALUES ('receipt',?,?,'gmail','request','connection',1,2,'{}','{}','uncertain',
          '2026-12-01','2026-12-01')`
        )
        .run(owner, project.id);
      new PolicyStore(db.sqlite).setMcpConnection(project.id, owner, false);
      if (state === "incomplete") {
        const row = () =>
          db.sqlite
            .prepare(
              "SELECT hash,created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1"
            )
            .get();
        const previous = row();
        db.sqlite.exec("DROP INDEX kosmora_service_write_operations_journal");
        expect(() => runMigrations(db)).toThrow("SQLITE_SERVICE_PREVIEW_SCHEMA_INCOMPLETE");
        expect(row()).toEqual(previous);
        return;
      }
      await runMigrations(db);
      await runMigrations(db);
      await runMigrations(clean);
      const installed = (sqlite: typeof db.sqlite) =>
        sqlite
          .prepare("SELECT hash,created_at FROM __drizzle_migrations ORDER BY created_at")
          .all();
      expect(installed(db.sqlite)).toEqual(installed(clean.sqlite));
      expect(
        db.sqlite.prepare("SELECT sql FROM sqlite_schema WHERE name='chat_branches'").get()?.sql
      ).toContain("'fork'");
      expect(
        db.sqlite
          .prepare("SELECT grant_ciphertext FROM kosmora_service_accounts WHERE project_id=?")
          .get(project.id)
      ).toEqual({ grant_ciphertext: "sealed-fixture" });
      expect(
        db.sqlite
          .prepare(
            "SELECT argument_version,status FROM kosmora_service_write_operations WHERE id='receipt'"
          )
          .get()
      ).toEqual({ argument_version: 2, status: "uncertain" });
      expect(new PolicyStore(db.sqlite).getMcpConnection(project.id, owner)).toEqual({
        enabled: 0,
        generation: 1
      });
      expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
      clean.close();
      rmSync(temp, { recursive: true, force: true });
    }
  }
);
