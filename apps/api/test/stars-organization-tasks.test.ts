import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  IdentityContext,
  OrganizationTaskPlanInput,
  OrganizationTaskPlanPage,
  OrganizationTaskPlanView,
  OrganizationTaskUpdate,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { ProjectAutomationPrivacy } from "../src/project-automation-privacy.js";

const config: StarsOrganizationInput = {
  name: "Team",
  autonomy: "A2",
  departments: [{ id: "d", name: "Development", parent_id: null, autonomy: "A2" }],
  participants: [{ id: "p", name: "Developer", kind: "agent", autonomy: "A2" }],
  assignments: [
    {
      id: "a",
      participant_id: "p",
      department_id: "d",
      manager_assignment_id: null,
      role: "executor",
      title: "Developer",
      autonomy: "A2"
    }
  ]
};
it("records dependencies and owner reports without starting execution or crossing organization scopes", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    let identity = {
      owner_id: "alice",
      actor_id: "alice",
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: "2026-12-09T00:00:00.000Z",
      expires_at: "2099-12-09T00:00:00.000Z"
    } as IdentityContext;
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: store,
      identityFor: () => identity
    });
    const org = store.createOrganization("alice", "alice", "tasks", config);
    const other = store.createOrganization("alice", "alice", "other", config);
    const url = (scope: string) =>
      "/api/v1/stars/organizations/" + encodeURIComponent(scope) + "/task-plans";
    const base = url(org.team_scope);
    const input: OrganizationTaskPlanInput = {
      client_request_id: "plan",
      expected_version: 1,
      title: "Release",
      nodes: [
        {
          id: "design",
          title: "Design",
          goal: "Design architecture",
          assignment_id: "a",
          depends_on: []
        },
        {
          id: "build",
          title: "Build",
          goal: "Implement architecture",
          assignment_id: "a",
          depends_on: ["design"]
        },
        {
          id: "research",
          title: "Research",
          goal: "Review existing tools",
          assignment_id: "a",
          depends_on: []
        }
      ]
    };
    const create = (body: OrganizationTaskPlanInput) =>
      app.inject({ method: "POST", url: base, payload: body });
    expect(
      (
        await create({
          ...input,
          nodes: input.nodes.map((n) => (n.id === "design" ? { ...n, depends_on: ["build"] } : n))
        })
      ).statusCode
    ).toBe(422);
    expect(
      (
        await create({
          ...input,
          nodes: input.nodes.map((n) => ({ ...n, assignment_id: "unknown" }))
        })
      ).statusCode
    ).toBe(422);
    const created = await create(input);
    expect(created.statusCode).toBe(200);
    const plan = created.json<OrganizationTaskPlanView>();
    expect(plan.nodes.map((n) => n.status)).toEqual([
      "ready_for_review",
      "blocked",
      "ready_for_review"
    ]);
    expect(plan.execution_enabled).toBe(false);
    expect(plan.nodes[0]?.execution_preflight).toEqual({
      authorized: false,
      blockers: ["RUNTIME_NOT_CONNECTED"]
    });
    expect(plan.nodes[1]?.execution_preflight.blockers).toContain("DEPENDENCIES");
    expect(plan.work_dag_preview.nodes[0]).not.toHaveProperty("assignment_id");
    expect((await create(input)).json<OrganizationTaskPlanView>()).toEqual(plan);
    expect((await create({ ...input, title: "Changed" })).statusCode).toBe(409);
    const update: OrganizationTaskUpdate = {
      expected_plan_version: 1,
      expected_organization_version: 1,
      node_id: "build",
      action: "accept_report",
      report: "Owner verified"
    };
    const report = (body: OrganizationTaskUpdate, scope = org.team_scope) =>
      app.inject({ method: "POST", url: url(scope) + "/" + plan.id + "/report", payload: body });
    expect((await report(update)).statusCode).toBe(422);
    expect((await report(update, other.team_scope)).statusCode).toBe(404);
    const accepted = await report({ ...update, node_id: "design" });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json<OrganizationTaskPlanView>().nodes.map((n) => n.status)).toEqual([
      "owner_accepted",
      "ready_for_review",
      "ready_for_review"
    ]);
    expect(
      accepted.json<OrganizationTaskPlanView>().nodes[0]?.execution_preflight.blockers
    ).toContain("TERMINAL_NODE");
    expect((await report({ ...update, node_id: "design" })).statusCode).toBe(409);
    store.replaceOrganization(org.team_scope, "alice", "alice", 1, {
      ...config,
      participants: config.participants.map((p) => ({ ...p, status: "paused" }))
    });
    expect((await report({ ...update, expected_plan_version: 2 })).statusCode).toBe(409);
    const page = (await app.inject(base)).json<OrganizationTaskPlanPage>();
    expect(page.items[0]?.nodes[1]?.execution_preflight).toEqual({
      authorized: false,
      blockers: [
        "RUNTIME_NOT_CONNECTED",
        "STALE_ORGANIZATION_VERSION",
        "ASSIGNMENT_UNAVAILABLE",
        "AUTONOMY_A0"
      ]
    });
    expect(page.items[0]?.nodes.map((n) => n.status)).toEqual([
      "owner_accepted",
      "blocked",
      "blocked"
    ]);
    expect(
      (await report({ ...update, expected_plan_version: 2, expected_organization_version: 2 }))
        .statusCode
    ).toBe(422);
    expect(
      (await app.inject(url(other.team_scope))).json<OrganizationTaskPlanPage>().items
    ).toEqual([]);
    identity = { ...identity, actor_id: "worker" };
    expect((await app.inject(base)).statusCode).toBe(403);
    identity = { ...identity, actor_id: "bob", owner_id: "bob" };
    expect((await app.inject(base)).statusCode).toBe(404);
    expect((await create(input)).statusCode).toBe(404);
    expect(db.sqlite.prepare("SELECT id FROM work_dags").all()).toEqual([]);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("alice", at, at);
    identity = { ...identity, actor_id: "alice", owner_id: "alice" };
    expect((await app.inject(base)).statusCode).toBe(423);
    const privacy = new ProjectAutomationPrivacy(db.sqlite);
    expect((await privacy.export("alice")).records.stars_organization_task_plans).toHaveLength(1);
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id=?")
      .run("alice");
    await privacy.delete("alice", 1);
    expect(db.sqlite.prepare("SELECT id FROM stars_organization_task_plans").all()).toEqual([]);
  } finally {
    await app.close();
    db.close();
  }
});

it("authorizes task transfer only for the owner and preserves dependency and report history", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    let identity = {
      owner_id: "alice",
      actor_id: "alice",
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: "2026-12-09T00:00:00.000Z",
      expires_at: "2099-12-09T00:00:00.000Z"
    } as IdentityContext;
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: store,
      identityFor: () => identity
    });
    const org = store.createOrganization("alice", "alice", "transfer-api", {
      ...config,
      participants: [...config.participants, { ...config.participants[0]!, id: "p2" }],
      assignments: [
        ...config.assignments,
        { ...config.assignments[0]!, id: "a2", participant_id: "p2" }
      ]
    });
    const input: OrganizationTaskPlanInput = {
      client_request_id: "plan",
      expected_version: 1,
      title: "Release",
      nodes: [
        { id: "done", title: "Done", goal: "First", assignment_id: "a", depends_on: [] },
        { id: "next", title: "Next", goal: "Second", assignment_id: "a", depends_on: ["done"] }
      ]
    };
    const base =
      "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope) + "/task-plans";
    const created = await app.inject({ method: "POST", url: base, payload: input });
    expect(created.statusCode).toBe(200);
    const plan = created.json<OrganizationTaskPlanView>();
    const endpoint = base + "/" + plan.id;
    const report = await app.inject({
      method: "POST",
      url: endpoint + "/report",
      payload: {
        expected_plan_version: 1,
        expected_organization_version: 1,
        node_id: "done",
        action: "accept_report",
        report: "Verified"
      }
    });
    expect(report.statusCode).toBe(200);
    const body = {
      expected_plan_version: 2,
      expected_organization_version: 1,
      node_id: "next",
      assignment_id: "a2",
      reason: "Transfer remaining work",
      confirm: true
    };
    const transfer = (payload = body) =>
      app.inject({ method: "POST", url: endpoint + "/transfer", payload });
    identity = { ...identity, actor_id: "worker" };
    expect((await transfer()).statusCode).toBe(403);
    identity = { ...identity, actor_id: "bob", owner_id: "bob" };
    expect((await transfer()).statusCode).toBe(404);
    identity = { ...identity, actor_id: "alice", owner_id: "alice" };
    expect((await transfer({ ...body, confirm: false })).statusCode).toBe(400);
    expect((await transfer({ ...body, node_id: "done" })).statusCode).toBe(422);
    expect((await transfer({ ...body, assignment_id: "a" })).statusCode).toBe(422);
    const result = await transfer();
    expect(result.statusCode).toBe(200);
    const next = result.json<OrganizationTaskPlanView>();
    expect(next.version).toBe(3);
    expect(next.reports).toEqual(report.json<OrganizationTaskPlanView>().reports);
    expect(next.input.nodes[1]).toEqual({ ...input.nodes[1], assignment_id: "a2" });
    expect(next.transfers?.[0]).toMatchObject({ node_id: "next", to_assignment_id: "a2" });
    expect((await transfer()).statusCode).toBe(409);
    expect(db.sqlite.prepare("SELECT id FROM work_dags").all()).toEqual([]);
  } finally {
    await app.close();
    db.close();
  }
});

it("atomically hands over reviewed open tasks and rolls back a failed roster rebase", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stars-roster-"));
  const file = join(dir, "test.db");
  const db = openDatabase(file);
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    let identity = {
      owner_id: "alice",
      actor_id: "alice",
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: "2026-12-09T00:00:00.000Z",
      expires_at: "2099-12-09T00:00:00.000Z"
    } as IdentityContext;
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: store,
      identityFor: () => identity
    });
    const org = store.createOrganization("alice", "alice", "transfer-api", {
      ...config,
      participants: [...config.participants, { ...config.participants[0]!, id: "p2" }],
      assignments: [
        ...config.assignments,
        { ...config.assignments[0]!, id: "a2", participant_id: "p2" }
      ]
    });
    const other = store.createOrganization("alice", "alice", "other-team", org.configuration);
    const input: OrganizationTaskPlanInput = {
      client_request_id: "plan",
      expected_version: 1,
      title: "Release",
      nodes: [
        { id: "done", title: "Done", goal: "First", assignment_id: "a", depends_on: [] },
        { id: "next", title: "Next", goal: "Second", assignment_id: "a", depends_on: ["done"] }
      ]
    };
    const base =
      "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope) + "/task-plans";
    const created = await app.inject({ method: "POST", url: base, payload: input });
    expect(created.statusCode).toBe(200);
    const plan = created.json<OrganizationTaskPlanView>();
    const endpoint = base + "/" + plan.id;
    const report = await app.inject({
      method: "POST",
      url: endpoint + "/report",
      payload: {
        expected_plan_version: 1,
        expected_organization_version: 1,
        node_id: "done",
        action: "accept_report",
        report: "Verified"
      }
    });
    expect(report.statusCode).toBe(200);
    const url = base.slice(0, -"/task-plans".length);
    const configuration = structuredClone(org.configuration);
    configuration.participants[0]!.status = "retired";
    configuration.assignments[0]!.status = "retired";
    const update = (handover?: unknown, next = configuration) =>
      app.inject({
        method: "PUT",
        url,
        payload: { expected_version: 1, configuration: next, handover }
      });
    const preview = await update();
    expect(preview.statusCode).toBe(409);
    expect(preview.json<{ tasks: unknown[] }>().tasks).toEqual([
      {
        plan_id: plan.id,
        plan_version: 2,
        plan_title: "Release",
        participant_id: "p",
        node_id: "next",
        title: "Next"
      }
    ]);
    const task = { plan_id: plan.id, plan_version: 2, node_id: "next" };
    const handover = { tasks: [task], assignment_id: "a2", confirm: true };
    identity = { ...identity, actor_id: "worker" };
    expect((await update(handover)).statusCode).toBe(403);
    identity = { ...identity, actor_id: "alice" };
    expect((await update({ ...handover, confirm: false })).statusCode).toBe(400);
    expect((await update({ ...handover, tasks: [{ ...task, plan_version: 1 }] })).statusCode).toBe(
      409
    );
    const invalid = structuredClone(configuration);
    invalid.participants[1]!.status = "paused";
    expect((await update(handover, invalid)).statusCode).toBe(422);
    expect(store.organization(org.team_scope, "alice")?.version).toBe(1);
    expect(store.organizationTaskPlans(org.team_scope, "alice").items[0]?.version).toBe(2);
    const created2 = await app.inject({
      method: "POST",
      url: base,
      payload: { ...input, client_request_id: "second" }
    });
    expect(created2.statusCode).toBe(200);
    expect((await update(handover)).statusCode).toBe(409);
    const both = {
      ...handover,
      tasks: [
        task,
        ...["done", "next"].map((node_id) => ({
          plan_id: created2.json<OrganizationTaskPlanView>().id,
          node_id,
          plan_version: 1
        }))
      ]
    };
    const result = await update(both);
    expect(result.statusCode, result.body).toBe(200);
    expect((await update(both)).statusCode).toBe(409);
    const plans = store.organizationTaskPlans(org.team_scope, "alice").items;
    expect(store.organizationTaskPlans(other.team_scope, "alice").items).toEqual([]);
    expect(store.organization(org.team_scope, "bob")).toBeNull();
    expect(plans).toHaveLength(2);
    for (const entry of plans) {
      expect(entry.organization_version).toBe(2);
      expect(entry.rebases).toHaveLength(1);
      expect(entry.version).toBe(4);
      expect(entry.input.nodes[1]).toEqual({ ...input.nodes[1], assignment_id: "a2" });
      if (entry.id === plan.id) {
        expect(entry.input.nodes[0]).toEqual(input.nodes[0]);
        expect(entry.reports).toEqual(report.json<OrganizationTaskPlanView>().reports);
      } else expect(entry.transfers).toHaveLength(2);
    }
    expect(db.sqlite.prepare("SELECT id FROM work_dags").all()).toEqual([]);
    await app.close();
    db.close();
    const restarted = openDatabase(file);
    try {
      await runMigrations(restarted);
      const restored = new StarsOrgStore(restarted.sqlite);
      expect(restored.organization(org.team_scope, "alice")?.version).toBe(2);
      expect(restored.organizationTaskPlans(org.team_scope, "alice").items).toEqual(plans);
      expect(restored.organizationTaskPlans(other.team_scope, "alice").items).toEqual([]);
      expect(restored.organization(other.team_scope, "alice")?.version).toBe(1);
    } finally {
      restarted.close();
    }
  } finally {
    await app.close();
    if (db.sqlite.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
