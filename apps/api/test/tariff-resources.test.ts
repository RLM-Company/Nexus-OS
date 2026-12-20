import type { StarsOrganizationInput } from "@cosmora/contracts";
import {
  ManagerWorkStore,
  openDatabase,
  ProjectStore,
  runMigrations,
  StarsOrgStore
} from "@cosmora/db";
import { afterEach, expect, it, vi } from "vitest";
import { AccountStore } from "../src/account-settings/account-store.js";
import { grantPlanTerm, parseEntitlementPolicy } from "../src/account-settings/entitlements.js";

const databases: ReturnType<typeof openDatabase>[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of databases.splice(0)) db.close();
});
const fixture = async () => {
  const db = openDatabase(":memory:");
  databases.push(db);
  await runMigrations(db);
  const policy = parseEntitlementPolicy(
    JSON.stringify({
      default_plan: "base",
      plans: [
        {
          code: "base",
          version: 1,
          limits: [],
          resources: { max_stars_agents: 1, max_concurrent_work: 1 }
        },
        {
          code: "extended",
          version: 1,
          limits: [],
          resources: { max_stars_agents: 2, max_concurrent_work: 2 }
        }
      ]
    })
  )!;
  const account = new AccountStore(db.sqlite, null, null, policy);
  const stars = new StarsOrgStore(db.sqlite, {
    maxOwnerAgents: (owner) => account.planResources(owner)?.max_stars_agents ?? null
  });
  const work = new ManagerWorkStore(db.sqlite, {
    maxConcurrentWork: 2,
    maxOwnerConcurrentWork: (owner) => account.planResources(owner)?.max_concurrent_work ?? null
  });
  return { db, policy, account, stars, work, projects: new ProjectStore(db.sqlite) };
};

const organization = (name: string, count: number): StarsOrganizationInput => ({
  name,
  autonomy: "A2",
  departments: [],
  assignments: [],
  participants: Array.from({ length: count }, (_, index) => ({
    id: "agent-" + index,
    name: "Agent " + index,
    kind: "agent",
    autonomy: "A2"
  }))
});

it("counts agents across current organizations and permits reductions after a downgrade", async () => {
  const { db, policy, stars, account } = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  const first = stars.createOrganization("alice", "alice", "first", organization("First", 1));
  expect(() =>
    stars.createOrganization("alice", "alice", "second", organization("Second", 1))
  ).toThrow("PLAN_STARS_AGENT_LIMIT");
  expect(stars.createOrganization("bob", "bob", "first", organization("First", 1))).toBeTruthy();
  grantPlanTerm(db.sqlite, policy, {
    owner: "alice",
    source: "resource-term",
    plan: "extended",
    startsAt: "2026-12-01T00:00:00.000Z",
    endsAt: "2026-12-02T00:00:00.000Z"
  });
  const second = stars.createOrganization("alice", "alice", "second", organization("Second", 1));
  expect(account.planResources("alice")?.max_stars_agents).toBe(2);
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
  expect(() =>
    stars.replaceOrganization(first.team_scope, "alice", "alice", 1, organization("First", 2))
  ).toThrow("PLAN_STARS_AGENT_LIMIT");
  stars.replaceOrganization(second.team_scope, "alice", "alice", 1, organization("Second", 0));
  expect(
    stars.organization(second.team_scope, "alice", 1)?.configuration.participants
  ).toHaveLength(1);
  expect(stars.organization(second.team_scope, "alice")?.configuration.participants).toHaveLength(
    0
  );
  expect(() =>
    stars.replaceOrganization(first.team_scope, "alice", "alice", 1, organization("First", 2))
  ).toThrow("PLAN_STARS_AGENT_LIMIT");
  stars.replaceOrganization(first.team_scope, "alice", "alice", 1, organization("First", 0));
  expect(
    stars.createOrganization("alice", "alice", "third", organization("Third", 1))
  ).toBeTruthy();
});

it("bounds running Work across projects without blocking another owner's queue", async () => {
  const { work, projects } = await fixture();
  const a = projects.createProject("First", "a", "alice").project;
  const b = projects.createProject("Second", "b", "alice").project;
  const c = projects.createProject("Third", "c", "bob").project;
  const create = (project: string, owner: string, id: string) =>
    work.create(project, owner, owner, {
      client_request_id: id,
      goal: "Create " + id,
      worker_role: "analyst",
      max_model_requests: 3,
      max_input_tokens: 32000,
      max_output_tokens: 6000
    })!;
  const first = create(a.id, "alice", "first");
  const blocked = Array.from({ length: 51 }, (_, index) => {
    const project =
      index === 0 ? b : projects.createProject("Queue", "q-" + index, "alice").project;
    return create(project.id, "alice", "queued-" + index);
  });
  const other = create(c.id, "bob", "other");
  expect(work.claim(first)?.status).toBe("running");
  expect(work.claim(blocked[0]!)).toBeNull();
  expect(work.pending().map((item) => item.id)).toEqual([other.id]);
  expect(work.claim(other)?.status).toBe("running");
});
