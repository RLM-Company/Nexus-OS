import { mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { registerCustomConnectorLibraryRoutes } from "../src/integrations/custom-connector-library-routes.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import { PolicyProjectsPrivacyAdapter } from "../src/account-settings/privacy/integrated-adapters.js";

const source = {
  connectorId: "crm",
  baseUrl: "https://api.example.com",
  document: JSON.stringify({
    openapi: "3.0.3",
    info: { description: "raw-fixture-private" },
    paths: { "/contacts": { get: {} } }
  })
};

it("upgrades previous schema, persists immutable scoped revisions, rejects stale saves and cascades deletion", async () => {
  const root = mkdtempSync(join(tmpdir(), "custom-library-"));
  const path = join(root, "fixture.db");
  const migrations = fileURLToPath(new URL("../../../packages/db/migrations", import.meta.url));
  const previous = join(root, "migrations");
  let db = openDatabase(path);
  try {
    cpSync(migrations, previous, { recursive: true });
    const journalFile = join(previous, "meta/_journal.json");
    const journal = JSON.parse(readFileSync(journalFile, "utf8")) as { entries: { idx: number }[] };
    writeFileSync(
      journalFile,
      JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx <= 122) })
    );
    await runMigrations(db, previous);
    const projects = new ProjectStore(db.sqlite);
    const a = projects.createEmptyProject("test-a", "Test A", "owner-a", "ACTIVE");
    const b = projects.createEmptyProject("test-b", "Test B", "owner-b", "ACTIVE");
    const scope = { ownerId: "owner-a", projectId: a.id };
    await runMigrations(db);
    const store = new CustomConnectorStore(db.sqlite);
    const hash = compileCustomConnectorDraft(source).draft_sha256;
    expect(() => store.save(scope, source, 0, "0".repeat(64))).toThrow("CUSTOM_DRAFT_CHANGED");
    expect(store.save(scope, source, 0, hash)).toMatchObject({ revision: 1, state: "draft" });
    expect(store.save(scope, source, 1, hash).revision).toBe(1);
    expect(() => store.save(scope, source, 0, hash)).toThrow("CUSTOM_REVISION_CONFLICT");
    expect(() => store.read({ ownerId: "owner-b", projectId: a.id }, "crm")).toThrow(
      "CUSTOM_PROJECT_NOT_FOUND"
    );
    expect(store.list({ ownerId: "owner-b", projectId: b.id })).toEqual([]);
    const changed = { ...source, baseUrl: "https://other.example.com" };
    expect(
      store.save(scope, changed, 1, compileCustomConnectorDraft(changed).draft_sha256).revision
    ).toBe(2);
    expect(store.read(scope, "crm", 1).draft.base_url).toBe(source.baseUrl);
    expect(store.revoke(scope, "crm", 2).state).toBe("revoked");
    expect(() =>
      db.sqlite.prepare("UPDATE kosmora_custom_connector_revisions SET draft_json='{}'").run()
    ).toThrow("CUSTOM_REVISION_IMMUTABLE");
    const ledger = db.sqlite.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all();
    await runMigrations(db);
    expect(db.sqlite.prepare("SELECT * FROM __drizzle_migrations ORDER BY id").all()).toEqual(
      ledger
    );
    db.close();
    db = openDatabase(path);
    expect(new CustomConnectorStore(db.sqlite).read(scope, "crm").state).toBe("revoked");
    expect(
      JSON.stringify(db.sqlite.prepare("SELECT * FROM kosmora_custom_connector_revisions").all())
    ).not.toContain("raw-fixture-private");
    db.sqlite.prepare("DELETE FROM projects WHERE id=?").run(a.id);
    expect(
      db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_custom_connector_revisions").get()?.n
    ).toBe(0);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("protects routes, retains history and includes drafts in owner export and erasure", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    const project = projects.createEmptyProject("test-a", "Test A", "owner-a", "ACTIVE");
    let owner = "owner-a";
    const origin = "https://kosmora.example";
    const store = new CustomConnectorStore(db.sqlite);
    registerCustomConnectorLibraryRoutes(
      app,
      {
        origin,
        projects,
        ownerActive: () => true,
        identityFor: () => ({ ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: owner, actor_id: owner })
      },
      store
    );
    const url = "/api/v1/projects/" + project.id + "/integrations/custom/crm";
    const payload = {
      expected_revision: 0,
      reviewed_draft_sha256: compileCustomConnectorDraft(source).draft_sha256,
      base_url: source.baseUrl,
      document: source.document
    };
    expect(
      (
        await app.inject({
          method: "PUT",
          url,
          headers: { origin: "https://other.example" },
          payload
        })
      ).statusCode
    ).toBe(403);
    expect(
      (await app.inject({ method: "PUT", url, headers: { origin }, payload })).statusCode
    ).toBe(200);
    expect((await app.inject(url + "/history")).json()).toMatchObject({ items: [{ revision: 1 }] });
    owner = "owner-b";
    expect((await app.inject(url)).statusCode).toBe(404);
    owner = "owner-a";
    expect((await app.inject(url)).json()).toMatchObject({
      draft: { execution_enabled: false, credentials_imported: false }
    });
    const exported = await app.inject(url + "/export");
    expect(exported.statusCode).toBe(200);
    expect(exported.json()).toMatchObject({
      format: "kosmora.custom-connector-export.v1",
      draft: { draft_sha256: payload.reviewed_draft_sha256 },
      executable: false,
      source_document_required_for_reimport: true
    });
    const plan = {
      expected_revision: 1,
      operation_id: compileCustomConnectorDraft(source).operations[0]!.id,
      arguments: {}
    };
    const planRequest = () =>
      app.inject({ method: "POST", url: url + "/plan", headers: { origin }, payload: plan });
    expect((await planRequest()).json()).toMatchObject({
      request: { method: "GET", url: "https://api.example.com/contacts" },
      network_dispatched: false,
      execution_enabled: false
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/revoke",
          headers: { origin },
          payload: { expected_revision: 1 }
        })
      ).statusCode
    ).toBe(200);
    expect((await planRequest()).json()).toMatchObject({
      error: { code: "CUSTOM_CONNECTOR_REVOKED" }
    });
    const privacy = new PolicyProjectsPrivacyAdapter(db.sqlite);
    expect((await privacy.export(owner)).records.kosmora_custom_connector_revisions).toHaveLength(
      1
    );
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES (?,1,'deleting','fixture',datetime('now'),datetime('now'))"
      )
      .run(owner);
    expect(() => store.revoke({ ownerId: owner, projectId: project.id }, "crm", 1)).toThrow(
      "CUSTOM_OWNER_FENCED"
    );
    await privacy.delete(owner, 1);
    expect(
      db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_custom_connector_heads").get()?.n
    ).toBe(0);
    expect(
      db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_custom_connector_revisions").get()?.n
    ).toBe(0);
  } finally {
    await app.close();
    db.close();
  }
});
