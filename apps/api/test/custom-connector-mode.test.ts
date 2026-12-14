import { randomUUID } from "node:crypto";
import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { customConnectorGrantPrivacy } from "../src/integrations/custom-connector-grant-privacy.js";
import { servicesForChat } from "../src/integrations/chat-tools.js";

const source = {
  connectorId: "crm",
  baseUrl: "https://api.example.com",
  document: JSON.stringify({
    openapi: "3.0.3",
    paths: {
      "/contacts": {
        get: { parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }] }
      }
    }
  })
};

it("only opt-in mode can create an exact inert proposal; revocation, expiry and revision invalidate access", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    const project = projects.createEmptyProject("fixture", "Fixture", "owner-a", "ACTIVE");
    const other = projects.createEmptyProject("fixture-b", "Fixture B", "owner-b", "ACTIVE");
    const scope = { ownerId: "owner-a", projectId: project.id };
    const drafts = new CustomConnectorStore(db.sqlite);
    const draft = compileCustomConnectorDraft(source);
    drafts.save(scope, source, 0, draft.draft_sha256);
    let now = 1000;
    const store = new CustomConnectorModeStore(db.sqlite, drafts, () => now);
    expect(store.tools(scope, "chat", () => true)).toEqual([]);
    const operation = draft.operations[0]!.id;
    const grantInput = {
      mode: "chat" as const,
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: [operation],
      expected_generation: null,
      lifetime_seconds: 60
    };
    const grant = store.configure(scope, "crm", grantInput);
    expect(store.tools(scope, "project_chat", () => true)).toEqual([]);
    expect(store.tools({ ...scope, ownerId: "owner-b" }, "chat", () => true)).toEqual([]);
    expect(store.tools(scope, "chat", () => false)).toEqual([]);
    let allowed = true;
    const tool = store.tools(scope, "chat", () => allowed)[0]!;
    expect(tool.definition.function.description).toContain("Does not access the remote service");
    const id = randomUUID();
    expect(await tool.invoke({ query: { limit: 2 } }, id)).toMatchObject({
      status: "PROPOSAL_ONLY",
      external_dispatched: false
    });
    expect(await tool.invoke({ query: { limit: 2 } }, id)).toMatchObject({ proposal_id: id });
    expect(store.proposals(scope)).toHaveLength(1);
    expect(() =>
      store.propose(scope, grant.generation, operation, { query: { limit: 3 } }, id)
    ).toThrow("CUSTOM_MODE_PROPOSAL_CONFLICT");
    expect(store.review(scope, grant.generation, id)).toMatchObject({
      plan: { url: "https://api.example.com/contacts?limit=2" },
      execution_authorized: false
    });
    expect(() =>
      store.review({ ownerId: "owner-b", projectId: other.id }, grant.generation, id)
    ).toThrow("CUSTOM_MODE_PROPOSAL_NOT_FOUND");
    allowed = false;
    expect(tool.active?.()).toBe(false);
    await expect(tool.invoke({}, randomUUID())).rejects.toThrow("CUSTOM_MODE_CHANGED");
    allowed = true;
    const confidential = servicesForChat(
      { forChat: () => [tool] },
      {
        getChat: () => ({ project_id: project.id, confidential: true })
      },
      "owner-a",
      "chat"
    );
    expect(confidential).toEqual([]);
    const access = servicesForChat(
      { forChat: () => [tool] },
      {
        getChat: () => ({ project_id: project.id, confidential: false })
      },
      "owner-a",
      "chat"
    );
    expect(access).toHaveLength(1);
    expect(
      (await customConnectorGrantPrivacy(db.sqlite).export("owner-a")).records.mode_proposals
    ).toHaveLength(1);
    store.revoke(scope, grant.generation);
    expect(store.proposals(scope)).toEqual([]);
    expect(tool.active?.()).toBe(false);
    const next = store.configure(scope, "crm", grantInput);
    now += 60_001;
    expect(store.tools(scope, "chat", () => true)).toEqual([]);
    expect(() => store.review(scope, next.generation, id)).toThrow(
      "CUSTOM_MODE_PROPOSAL_NOT_FOUND"
    );
    const manager = store.configure(scope, "crm", { ...grantInput, mode: "project_chat" });
    expect(store.tools(scope, "chat", () => true)).toEqual([]);
    expect(store.tools(scope, "project_chat", () => true)).toHaveLength(1);
    const changed = { ...source, baseUrl: "https://other.example.com" };
    drafts.save(scope, changed, 1, compileCustomConnectorDraft(changed).draft_sha256);
    expect(store.list(scope)).toEqual([]);
    expect(() => store.propose(scope, manager.generation, operation, {}, randomUUID())).toThrow(
      "CUSTOM_MODE_CHANGED"
    );
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});
