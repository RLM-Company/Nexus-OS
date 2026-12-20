import type {
  IdentityContext,
  StarsOrganizationInput,
  StarsProactiveRule,
  StarsProactivePage
} from "@cosmora/contracts";
import {
  canAutoEvaluateOrganizationInitiative,
  canProposeOrganizationInitiative,
  nextDispatchAt
} from "@cosmora/core";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";
import { ProjectAutomationPrivacy } from "../src/project-automation-privacy.js";

const config: StarsOrganizationInput = {
  name: "Team",
  autonomy: "A2",
  departments: [{ id: "d", name: "Business", parent_id: null, autonomy: "A2" }],
  participants: [
    { id: "agent", name: "Agent", kind: "agent", autonomy: "A2" },
    { id: "human", name: "Human", kind: "human", autonomy: "A2" }
  ],
  assignments: [
    {
      id: "a",
      participant_id: "agent",
      department_id: "d",
      manager_assignment_id: null,
      role: "executor",
      title: "Agent",
      autonomy: "A2"
    },
    {
      id: "h",
      participant_id: "human",
      department_id: "d",
      manager_assignment_id: null,
      role: "executor",
      title: "Human",
      autonomy: "A2"
    }
  ]
};
it("collects one due proposal, waits for review, rejects stale scopes and never starts execution", async () => {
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
    const org = store.createOrganization("alice", "alice", "initiative", config);
    const other = store.createOrganization("alice", "alice", "other", config);
    const url = (scope: string) =>
      "/api/v1/stars/organizations/" + encodeURIComponent(scope) + "/initiatives";
    const base = url(org.team_scope);
    const runtimeUrl = base.replace(/\/initiatives$/, "/runtime");
    const runtime = await app.inject(runtimeUrl);
    expect(runtime.statusCode).toBe(200);
    expect(
      runtime.json<{
        execution_enabled: boolean;
        handoff_enabled: boolean;
        local: { available: boolean };
        cloud: { available: boolean };
      }>()
    ).toMatchObject({
      execution_enabled: false,
      handoff_enabled: false,
      local: { available: false },
      cloud: { available: false }
    });

    const due = new Date(Date.now() + 3600000).toISOString();
    const input = {
      client_request_id: "one",
      expected_organization_version: 1,
      assignment_id: "a",
      title: "Daily review",
      goal: "Review expenses",
      due_at: due,
      mode: "daily" as const
    };
    const create = (body: typeof input) => app.inject({ method: "POST", url: base, payload: body });
    expect((await create({ ...input, assignment_id: "h" })).statusCode).toBe(409);
    expect((await create({ ...input, assignment_id: "unknown" })).statusCode).toBe(409);
    const first = await create(input);
    expect(first.statusCode).toBe(200);
    const rule = first.json<StarsProactiveRule>();
    expect(rule.status).toBe("scheduled");
    expect((await create(input)).json<StarsProactiveRule>()).toEqual(rule);
    expect((await create({ ...input, goal: "Changed" })).statusCode).toBe(409);
    expect(
      store.collectProactiveRules(
        new Date(Date.parse(due) - 1).toISOString(),
        canProposeOrganizationInitiative
      )
    ).toBe(0);
    expect(store.collectProactiveRules(due, canProposeOrganizationInitiative)).toBe(1);
    expect(store.collectProactiveRules(due, canProposeOrganizationInitiative)).toBe(0);
    const later = new Date(Date.parse(due) + 3 * 86400000).toISOString();
    expect(store.collectProactiveRules(later, canProposeOrganizationInitiative)).toBe(0);
    const pending = (await app.inject(base)).json<StarsProactivePage>().items[0]!;
    expect(pending.status).toBe("pending_review");
    expect(pending.recorded_count).toBe(1);
    expect(pending.execution_enabled).toBe(false);
    expect((await app.inject(url(other.team_scope))).json<StarsProactivePage>().items).toEqual([]);
    const reviewed = store.reviewProactiveRule(
      org.team_scope,
      "alice",
      rule.id,
      { expected_version: pending.version, action: "dismiss" },
      canProposeOrganizationInitiative,
      (dueAt, now) => nextDispatchAt("daily", dueAt, now),
      later
    );
    expect(reviewed.status).toBe("scheduled");
    expect(reviewed.due_at > later).toBe(true);
    store.replaceOrganization(org.team_scope, "alice", "alice", 1, { ...config, autonomy: "A1" });
    expect(store.collectProactiveRules(reviewed.due_at, canProposeOrganizationInitiative)).toBe(0);
    expect((await app.inject(base)).json<StarsProactivePage>().items[0]?.status).toBe("blocked");
    expect(
      (await create({ ...input, client_request_id: "low", expected_organization_version: 2 }))
        .statusCode
    ).toBe(409);
    identity = { ...identity, owner_id: "bob", actor_id: "bob" };
    expect((await app.inject(base)).statusCode).toBe(404);
    expect((await app.inject(runtimeUrl)).statusCode).toBe(404);
    identity = { ...identity, owner_id: "alice", actor_id: "worker" };
    expect((await app.inject(base)).statusCode).toBe(403);
    expect(db.sqlite.prepare("SELECT id FROM work_dags").all()).toEqual([]);
    const at = new Date().toISOString();
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES(?,1,'quiescing','fixture',?,?)"
      )
      .run("alice", at, at);
    const privacy = new ProjectAutomationPrivacy(db.sqlite);
    expect((await privacy.export("alice")).records.stars_proactive_rules).toHaveLength(1);
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id=?")
      .run("alice");
    await privacy.delete("alice", 1);
    expect(db.sqlite.prepare("SELECT id FROM stars_proactive_rules").all()).toEqual([]);
  } finally {
    await app.close();
    db.close();
  }
});

it("enforces individual initiative ceilings independently of the organization autonomy", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    const initial: StarsOrganizationInput = {
      ...config,
      autonomy: "A5",
      departments: config.departments.map((d) => ({ ...d, autonomy: "A5" })),
      participants: config.participants.map((p) =>
        p.kind === "agent" ? { ...p, autonomy: "A5" } : p
      ),
      assignments: config.assignments.map((a) => ({ ...a, autonomy: "A5" }))
    };
    const org = store.createOrganization("alice", "alice", "initiative-policy", initial);
    expect(canAutoEvaluateOrganizationInitiative(org, "a")).toBe(true);
    const manual = structuredClone(initial);
    manual.participants[0]!.initiative_policy = "manual";
    const second = store.replaceOrganization(org.team_scope, "alice", "alice", 1, manual);
    expect(canProposeOrganizationInitiative(second, "a")).toBe(true);
    expect(canAutoEvaluateOrganizationInitiative(second, "a")).toBe(false);
    const denied = structuredClone(manual);
    denied.participants[0]!.initiative_policy = "disabled";
    const third = store.replaceOrganization(org.team_scope, "alice", "alice", 2, denied);
    expect(canProposeOrganizationInitiative(third, "a")).toBe(false);
    expect(canAutoEvaluateOrganizationInitiative(third, "a")).toBe(false);
  } finally {
    db.close();
  }
});
