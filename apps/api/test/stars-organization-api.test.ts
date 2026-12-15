import type {
  IdentityContext,
  StarsOrganization,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import { validateOrganizationTaskRebase, validateOrganizationTaskTransfer } from "@cosmora/core";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";

const base = "/api/v1/stars/organizations";
const configuration: StarsOrganizationInput = {
  name: "Business group",
  autonomy: "A5",
  departments: [],
  participants: [],
  assignments: []
};

it("persists separate owner-scoped revisions without granting runtime or human access", async () => {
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
    const create = { client_request_id: "one", configuration };
    const first = await app.inject({ method: "POST", url: base, payload: create });
    expect(first.statusCode).toBe(201);
    const saved = first.json<StarsOrganization & { execution_enabled: boolean }>();
    expect(saved.execution_enabled).toBe(false);
    expect(saved.version).toBe(1);
    expect(saved.changed_by).toBe("alice");
    const url = base + "/" + saved.team_scope;
    expect((await app.inject({ method: "POST", url: base, payload: create })).json()).toEqual(
      saved
    );
    const second = await app.inject({
      method: "POST",
      url: base,
      payload: { ...create, client_request_id: "two" }
    });
    expect(second.statusCode).toBe(201);
    expect(second.json<StarsOrganization>().team_scope).not.toBe(saved.team_scope);
    expect((await app.inject(base)).json<{ items: unknown[] }>().items).toHaveLength(2);
    expect(store.current(saved.team_scope, "alice")).toBeNull();
    expect(store.version(saved.team_scope, "alice", 1)).toBeNull();

    const update = { expected_version: 1, configuration: { ...configuration, name: "Updated" } };
    const updated = await app.inject({ method: "PUT", url, payload: update });
    expect(updated.json<StarsOrganization>().version).toBe(2);
    expect((await app.inject({ method: "PUT", url, payload: update })).statusCode).toBe(409);
    const historical = await app.inject(url + "?version=1");
    expect(historical.json<StarsOrganization>().configuration.name).toBe(configuration.name);
    expect((await app.inject(url)).json<StarsOrganization>().configuration.name).toBe("Updated");
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/v1/stars/missions",
          payload: { client_request_id: "try", team_scope: saved.team_scope, goal: "Run" }
        })
      ).statusCode
    ).toBe(409);

    identity = { ...identity, owner_id: "bob", actor_id: "bob" };
    expect((await app.inject(url)).statusCode).toBe(404);
    expect((await app.inject(base)).json<{ items: unknown[] }>().items).toEqual([]);
    expect((await app.inject({ method: "PUT", url, payload: update })).statusCode).toBe(404);
    identity = { ...identity, owner_id: "alice", actor_id: "other" };
    expect((await app.inject(base)).statusCode).toBe(403);
    identity = { ...identity, actor_id: "alice" };

    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("alice", at, at);
    expect((await app.inject(url)).statusCode).toBe(423);
    expect((await app.inject({ method: "POST", url: base, payload: create })).statusCode).toBe(423);
  } finally {
    await app.close();
    db.close();
  }
});

it("rejects archive and retirement through every store revision path with open tasks", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    const initial: StarsOrganizationInput = {
      ...configuration,
      departments: [{ id: "dept", name: "Team", parent_id: null, autonomy: "A3" }],
      participants: [{ id: "agent", name: "Agent", kind: "agent", autonomy: "A3" }],
      assignments: [
        {
          id: "job",
          participant_id: "agent",
          department_id: "dept",
          manager_assignment_id: null,
          role: "executor",
          title: "Task owner",
          autonomy: "A3"
        }
      ]
    };
    const org = store.createOrganization("alice", "alice", "lifecycle", initial);
    const plan = store.createOrganizationTaskPlan(
      org.team_scope,
      "alice",
      "alice",
      {
        client_request_id: "plan",
        expected_version: 1,
        title: "Open plan",
        nodes: [{ id: "node", assignment_id: "job", title: "Task", goal: "Do it", depends_on: [] }]
      },
      () => {}
    );
    const archived = structuredClone(initial);
    archived.participants[0]!.archived = true;
    const replace = (next: StarsOrganizationInput) =>
      store.replaceOrganization(org.team_scope, "alice", "alice", 1, next);
    expect(() => replace(archived)).toThrow("AGENT_HAS_OPEN_TASKS");
    expect(() =>
      store.replaceOrganization(org.team_scope, "alice", "alice", 1, archived, {
        proposal_id: "proposal",
        base_version: 1,
        source: "candidate"
      })
    ).toThrow("AGENT_HAS_OPEN_TASKS");
    const retired = structuredClone(initial);
    retired.participants[0]!.status = "retired";
    retired.assignments[0]!.status = "retired";
    expect(() => replace(retired)).toThrow("AGENT_HAS_OPEN_TASKS");
    expect(store.organization(org.team_scope, "alice")?.version).toBe(1);
    store.updateOrganizationTaskPlan(
      org.team_scope,
      "alice",
      "alice",
      plan.id,
      {
        expected_plan_version: 1,
        expected_organization_version: 1,
        node_id: "node",
        action: "cancel",
        report: "Cancelled by owner"
      },
      () => {}
    );
    expect(replace(archived).version).toBe(2);
  } finally {
    db.close();
  }
});

it("transfers an unstarted task atomically and preserves its identity and audit trail", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    const initial: StarsOrganizationInput = {
      ...configuration,
      departments: [{ id: "dept", name: "Team", parent_id: null, autonomy: "A3" }],
      participants: [
        { id: "first", name: "First", kind: "agent", autonomy: "A3" },
        { id: "second", name: "Second", kind: "agent", autonomy: "A3" }
      ],
      assignments: ["first", "second"].map((id) => ({
        id,
        participant_id: id,
        department_id: "dept",
        manager_assignment_id: null,
        role: "executor" as const,
        title: id,
        autonomy: "A3" as const
      }))
    };
    const org = store.createOrganization("alice", "alice", "transfer", initial);
    const input = {
      client_request_id: "plan",
      expected_version: 1,
      title: "Transfer plan",
      nodes: [{ id: "node", assignment_id: "first", title: "Task", goal: "Do it", depends_on: [] }]
    };
    const plan = store.createOrganizationTaskPlan(
      org.team_scope,
      "alice",
      "alice",
      input,
      () => {}
    );
    const transfer = {
      expected_plan_version: 1,
      expected_organization_version: 1,
      node_id: "node",
      assignment_id: "second",
      reason: "Owner reassignment",
      confirm: true as const
    };
    const apply = () =>
      store.transferOrganizationTask(
        org.team_scope,
        "alice",
        "alice",
        plan.id,
        transfer,
        validateOrganizationTaskTransfer
      );
    const next = apply();
    expect(next.id).toBe(plan.id);
    expect(next.version).toBe(2);
    expect(next.input.nodes).toEqual([{ ...input.nodes[0], assignment_id: "second" }]);
    expect(next.transfers).toMatchObject([
      {
        from_assignment_id: "first",
        to_assignment_id: "second",
        plan_version: 2,
        actor_id: "alice"
      }
    ]);
    expect(() => apply()).toThrow("STALE_VERSION");
    const archived = structuredClone(initial);
    archived.participants[0]!.archived = true;
    expect(store.replaceOrganization(org.team_scope, "alice", "alice", 1, archived).version).toBe(
      2
    );
    const rebased = store.rebaseOrganizationTaskPlan(
      org.team_scope,
      "alice",
      "alice",
      plan.id,
      { expected_plan_version: 2, expected_organization_version: 2, confirm: true },
      validateOrganizationTaskRebase
    );
    expect(rebased.organization_version).toBe(2);
    expect(rebased.input.expected_version).toBe(2);
    expect(rebased.input.nodes).toEqual(next.input.nodes);
    expect(rebased.transfers).toEqual(next.transfers);
    expect(rebased.rebases).toMatchObject([
      { from_organization_version: 1, to_organization_version: 2, plan_version: 3 }
    ]);
  } finally {
    db.close();
  }
});

it("returns only changed agent snapshots, paginated and scoped to the owner", async () => {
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
    const initial: StarsOrganizationInput = {
      ...configuration,
      participants: [{ id: "agent", kind: "agent", name: "Original", autonomy: "A2" }]
    };
    const org = store.createOrganization("alice", "alice", "history", initial);
    const changed = structuredClone(initial);
    changed.participants[0]!.name = "Updated";
    store.replaceOrganization(org.team_scope, "alice", "alice", 1, changed);
    for (let version = 2; version <= 22; version++) {
      store.replaceOrganization(org.team_scope, "alice", "alice", version, {
        ...changed,
        name: "Revision " + version
      });
    }
    const url = base + "/" + org.team_scope + "/agents/agent/history";
    const latest = await app.inject(url);
    expect(latest.statusCode).toBe(200);
    expect(latest.json()).toEqual({ items: [], next_cursor: 4 });
    const older = await app.inject(url + "?before=4");
    expect(older.statusCode).toBe(200);
    expect(older.json()).toMatchObject({
      next_cursor: null,
      items: [
        {
          version: 2,
          changed_by: "alice",
          before: { participant: { name: "Original" } },
          after: { participant: { name: "Updated" } }
        },
        { version: 1, before: null, after: { participant: { name: "Original" } } }
      ]
    });
    identity = { ...identity, actor_id: "worker" };
    expect((await app.inject(url)).statusCode).toBe(403);
    identity = { ...identity, owner_id: "bob", actor_id: "bob" };
    expect((await app.inject(url)).statusCode).toBe(404);
  } finally {
    await app.close();
    db.close();
  }
});
