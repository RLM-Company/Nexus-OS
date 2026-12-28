import { createHash, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ManagerWork } from "@cosmora/contracts";
import {
  AutomationStore,
  ManagerWorkStore,
  openDatabase,
  ProjectStore,
  runMigrations
} from "@cosmora/db";
import { expect, it } from "vitest";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { planCustomConnectorRequest } from "../src/integrations/custom-connector-request.js";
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
    store.setStarsAuthority(
      (_, subject, action) =>
        subject === "subject-a" &&
        action.connector === "crm" &&
        action.method === "GET" &&
        operations.includes(action.operation)
    );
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
      const single = {
        name: tool.definition.function.name,
        arguments: { path: { id: "A1" }, body: { quantity: 1 } }
      };
      const pair = {
        ...single,
        arguments: { ...single.arguments, alternative_body: { quantity: 2 } }
      };
      for (const batch of [
        [single, pair],
        [pair, single],
        [pair, pair]
      ]) {
        expect(() => splitWorkProposals({ ...data, integration_proposals: batch }, [tool])).toThrow(
          "CUSTOM_VARIANT_CONFLICT"
        );
      }
      expect(
        splitWorkProposals(
          {
            ...data,
            integration_proposals: [pair, { ...single, arguments: { path: { id: "A2" } } }]
          },
          [tool]
        ).calls
      ).toHaveLength(2);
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

it("preserves a real legacy Chat grant and proposal across migration 0127", async () => {
  const db = openDatabase(":memory:");
  const folder = mkdtempSync(join(tmpdir(), "custom-mode-upgrade-"));
  try {
    cpSync(fileURLToPath(new URL("../../../packages/db/migrations", import.meta.url)), folder, {
      recursive: true
    });
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as {
      entries: { idx: number }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= 126);
    writeFileSync(journalPath, JSON.stringify(journal));
    await runMigrations(db, folder);
    const project = new ProjectStore(db.sqlite).createEmptyProject(
      "legacy",
      "Legacy",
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
    const operation = draft.operations[0]!.id;
    const generation = randomUUID();
    const proposal = randomUUID();
    const plan = planCustomConnectorRequest(draft, operation, {});
    const digest = createHash("sha256")
      .update(
        JSON.stringify([scope.ownerId, scope.projectId, generation, "chat", 1, operation, plan])
      )
      .digest("hex");
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_custom_connector_mode_grants(owner_id,project_id,connector_id,mode,revision,generation,operation_ids_json,expires_at) VALUES(?,?,?,?,?,?,?,?)"
      )
      .run(
        scope.ownerId,
        scope.projectId,
        "crm",
        "chat",
        1,
        generation,
        JSON.stringify([operation]),
        Date.now() + 600000
      );
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_custom_connector_mode_proposals(generation,proposal_id,operation_id,arguments_json,plan_sha256,created_at) VALUES(?,?,?,?,?,?)"
      )
      .run(generation, proposal, operation, "{}", digest, Date.now());
    await runMigrations(db);
    const store = new CustomConnectorModeStore(db.sqlite, drafts);
    expect(store.review(scope, generation, proposal)).toMatchObject({
      mode: "chat",
      subject_id: "",
      plan,
      execution_authorized: false
    });
    expect(store.tools(scope, "work", () => true, "legacy")).toEqual([]);
    store.revoke(scope, generation);
    expect(store.proposals(scope)).toEqual([]);
    expect(db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

it("resolves an actual automation run to its pinned trigger/version/node and rejects disabled triggers", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const project = new ProjectStore(db.sqlite).createEmptyProject(
      "fixture",
      "Fixture",
      "owner-a",
      "ACTIVE"
    );
    const store = new AutomationStore(db.sqlite);
    const works = new ManagerWorkStore(db.sqlite);
    const node = {
      id: "node-a",
      title: "Fixture task",
      goal: "Prepare a proposal",
      depends_on: []
    };
    const definition = works.workflows.create(
      project.id,
      "owner-a",
      {
        name: "Fixture workflow",
        description: "Synthetic owner-scoped workflow",
        parameters: [],
        nodes: [node],
        requirements: ["work.files.create"],
        expected_results: ["report.md"]
      },
      "fixture-workflow"
    );
    const trigger = store.createTrigger("owner-a", project.id, "owner-a", {
      client_request_id: randomUUID(),
      workflow_id: definition.id,
      definition_version: definition.version,
      kind: "manual",
      inputs: {}
    });
    const queued = store.enqueue("owner-a", project.id, trigger, "owner-a");
    const claimed = store.claim("owner-a", queued.id, "fixture", 60000, "owner-a")!;
    const graph = works.dag.create(project.id, "owner-a", "owner-a", {
      client_request_id: "automation:fixture",
      title: "Fixture graph",
      nodes: [node]
    });
    store.transition("owner-a", claimed.id, claimed.version, {
      status: "running",
      dagId: graph.id
    });
    const work = {
      id: "work-a",
      owner_id: "owner-a",
      project_id: project.id,
      dag_binding: { graph_id: graph.id, node_id: "node-a", attempt: 1, bound: true }
    } as ManagerWork;
    expect(workIntegrationTarget(db.sqlite, work, graph)).toEqual({
      mode: "automation",
      subject: trigger.id + ":" + String(definition.version) + ":node-a"
    });
    store.controlTrigger("owner-a", project.id, trigger.id, trigger.version, "paused");
    expect(workIntegrationTarget(db.sqlite, work, graph)).toBeNull();
  } finally {
    db.close();
  }
});
