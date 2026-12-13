import { randomUUID } from "node:crypto";
import type { ManagerWork } from "@cosmora/contracts";
import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import {
  proposalRequestId,
  splitWorkProposals,
  workIntegrationTarget,
  workProposalInstruction
} from "../src/integrations/custom-connector-runtime-modes.js";

it("scopes every task mode to its exact subject and invalidates stale captured tools", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const project = new ProjectStore(db.sqlite).createEmptyProject(
      "fixture",
      "Fixture",
      "owner-a",
      "ACTIVE"
    );
    const scope = { ownerId: "owner-a", projectId: project.id };
    const source = {
      connectorId: "crm",
      baseUrl: "https://api.example.com",
      document: JSON.stringify({ openapi: "3.0.3", paths: { "/contacts": { get: {} } } })
    };
    const drafts = new CustomConnectorStore(db.sqlite);
    const draft = compileCustomConnectorDraft(source);
    drafts.save(scope, source, 0, draft.draft_sha256);
    const store = new CustomConnectorModeStore(db.sqlite, drafts);
    const operations = [draft.operations[0]!.id];
    for (const mode of ["work", "koscode", "stars", "automation"] as const) {
      const input = {
        mode,
        revision: 1,
        draft_sha256: draft.draft_sha256,
        operations,
        expected_generation: null,
        lifetime_seconds: 600
      };
      expect(() => store.configure(scope, "crm", input)).toThrow("CUSTOM_MODE_SUBJECT_INVALID");
      const grant = store.configure(scope, "crm", { ...input, subject_id: "subject-a" });
      expect(store.tools(scope, mode, () => true)).toEqual([]);
      expect(store.tools(scope, mode, () => true, "subject-b")).toEqual([]);
      const tool = store.tools(scope, mode, () => true, "subject-a")[0]!;
      expect(workProposalInstruction([tool])).toContain(tool.definition.function.name);
      const data = {
        files: [{ name: "result.txt", content: "fixture" }],
        integration_proposals: [{ name: tool.definition.function.name, arguments: {} }]
      };
      const parsed = splitWorkProposals(data, [tool]);
      expect(parsed.draft).toEqual({ files: data.files });
      expect(() => splitWorkProposals(data, [])).toThrow("CUSTOM_MODE_CHANGED");
      const id = proposalRequestId([mode, "fixture"]);
      expect(id).toBe(proposalRequestId([mode, "fixture"]));
      expect(await parsed.calls[0]!.tool.invoke(parsed.calls[0]!.args, id)).toMatchObject({
        status: "PROPOSAL_ONLY",
        subject_id: "subject-a",
        external_dispatched: false
      });
      expect(store.review(scope, grant.generation, id)).toMatchObject({
        mode,
        subject_id: "subject-a",
        execution_authorized: false
      });
      const replacement = store.configure(scope, "crm", {
        ...input,
        subject_id: "subject-a",
        expected_generation: grant.generation
      });
      expect(tool.active?.()).toBe(false);
      await expect(tool.invoke({}, randomUUID())).rejects.toThrow("CUSTOM_MODE_CHANGED");
      expect(
        store.tools(scope, mode, () => true, "subject-a")[0]!.definition.function.name
      ).not.toBe(tool.definition.function.name);
      store.revoke(scope, replacement.generation);
    }
    expect(store.proposals(scope)).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("does not grant standalone Work access to unresolved, paused or automation graphs", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const work = { id: "work-a", owner_id: "owner-a", project_id: "project-a" } as ManagerWork;
    expect(workIntegrationTarget(db.sqlite, work, null)).toEqual({
      mode: "work",
      subject: "work-a"
    });
    const bound = {
      ...work,
      dag_binding: { graph_id: "graph-a", node_id: "node-a", attempt: 1, bound: true }
    };
    const graph = {
      id: "graph-a",
      project_id: "project-a",
      owner_id: "owner-a",
      client_request_id: "automation:fixture",
      mode: "active"
    };
    expect(workIntegrationTarget(db.sqlite, bound, null)).toBeNull();
    expect(workIntegrationTarget(db.sqlite, bound, graph)).toBeNull();
    expect(
      workIntegrationTarget(db.sqlite, bound, { ...graph, client_request_id: "org-stage:fixture" })
    ).toEqual({ mode: "stars", subject: "work-a" });
    expect(workIntegrationTarget(db.sqlite, bound, { ...graph, mode: "paused" })).toBeNull();
    expect(workIntegrationTarget(db.sqlite, bound, { ...graph, owner_id: "owner-b" })).toBeNull();
  } finally {
    db.close();
  }
});
