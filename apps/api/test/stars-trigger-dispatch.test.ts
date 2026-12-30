import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations, StarsMissionStore } from "@cosmora/db";
import { createStarsMission } from "@cosmora/core";
import { dispatchStarsTrigger } from "../src/stars-trigger-dispatch.js";
import { tickStarsAutomation } from "../src/stars-automation-ticker.js";

const owner = "local-owner";
const at = "2026-12-08T10:00:00.000Z";
let db: ReturnType<typeof openDatabase>;
let missions: StarsMissionStore;

beforeEach(async () => {
  db = openDatabase(":memory:");
  await runMigrations(db);
  missions = new StarsMissionStore(db.sqlite);
  db.sqlite
    .prepare(
      "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES ('project-a',?,'P','ACTIVE','now','now')"
    )
    .run(owner);
});
afterEach(() => db.close());

function workingMission(id: string) {
  const mission = createStarsMission({ id, team_scope: "project-a" });
  return {
    ...mission,
    stage: "working" as const,
    agents: [
      {
        id: "manager",
        role: "manager" as const,
        task: "Coordinate",
        context_scopes: ["project-a"],
        status: "assigned" as const,
        replaced_by: null,
        handoff: null
      }
    ]
  };
}
describe("Stars trigger dispatch", () => {
  it("persists one wake message and ignores a repeated event or restart", () => {
    missions.save(workingMission("m-1"), owner, 0);
    const spec = { source_id: "event-1", kind: "event" as const, project_id: null, at };
    const first = dispatchStarsTrigger(missions, owner, spec);
    expect(first.applied).toBe(true);
    expect(first.wake).toBe(true);
    expect(first.message_id).toBeTruthy();
    const repeated = dispatchStarsTrigger(missions, owner, spec);
    expect(repeated.applied).toBe(false);
    expect(repeated.reason).toBe("already_dispatched");
    // Restart: a new store instance over the same database still sees the wake.
    const reopened = new StarsMissionStore(db.sqlite);
    const afterRestart = dispatchStarsTrigger(reopened, owner, spec);
    expect(afterRestart.applied).toBe(false);
    expect(afterRestart.reason).toBe("already_dispatched");
    const saved = missions.get("m-1", owner) as unknown as {
      messages: Array<{ text: string }>;
      version: number;
    };
    expect(
      saved.messages.filter((message) => message.text.includes(first.message_id!))
    ).toHaveLength(1);
    expect(saved.version).toBe(2);
  });

  it("does not create a mission or wake when the dependency is unfinished", () => {
    missions.save(workingMission("m-2"), owner, 0);
    missions.save(workingMission("dep-2"), owner, 0);
    const spec = {
      source_id: "dep-2",
      kind: "condition" as const,
      project_id: null,
      at,
      wait_for: ["dep-2"]
    };
    const blocked = dispatchStarsTrigger(missions, owner, spec);
    expect(blocked.wake).toBe(false);
    expect(blocked.waiting).toBe(true);
    expect(missions.list(owner)).toHaveLength(2);
  });

  it("repeats a tick without creating duplicate wakes or model work", () => {
    missions.save(workingMission("m-tick"), owner, 0);
    const first = tickStarsAutomation(missions, [owner], at);
    expect(first.some((item) => item.applied)).toBe(true);
    const second = tickStarsAutomation(
      new StarsMissionStore(db.sqlite),
      [owner],
      "2026-12-08T10:00:15.000Z"
    );
    expect(second.every((item) => !item.applied)).toBe(true);
    const saved = missions.get("m-tick", owner) as unknown as { messages: unknown[] };
    expect(saved.messages).toHaveLength(1);
  });

  it("checks actual agent dependencies and issues just one daily notification across ticks", () => {
    const mission = workingMission("dependent");
    expect(missions.listActiveOwnerIds()).not.toContain(owner);
    const worker = { ...mission.agents[0]!, role: "executor" as const, id: "pricing" };
    missions.save(
      { ...mission, agents: [...mission.agents, worker], dependencies: { manager: ["pricing"] } },
      owner,
      0
    );
    const poll = (date: string) =>
      tickStarsAutomation(missions, missions.listActiveOwnerIds(), date).filter((r) => r.applied);
    expect(poll(at)).toHaveLength(0);
    missions.save(
      {
        ...mission,
        version: 2,
        agents: [...mission.agents, { ...worker, status: "completed" }],
        dependencies: { manager: ["pricing"] }
      },
      owner,
      1
    );
    expect(poll(at)).toHaveLength(1);
    expect(poll("2026-12-08T23:59:59.999Z")).toHaveLength(0);
    expect(poll("2026-12-09T00:00:00.000Z")).toHaveLength(1);
    expect(missions.get("dependent", owner)?.messages).toHaveLength(2);
  });
  it("recognises reminders saved before daily key normalisation", () => {
    missions.save(workingMission("older"), owner, 0);
    expect(
      dispatchStarsTrigger(missions, owner, {
        source_id: "condition:older:2026-12-08",
        mission_id: "older",
        kind: "event",
        project_id: null,
        at
      }).applied
    ).toBe(true);
    expect(tickStarsAutomation(missions, [owner], "2026-12-08T10:15:00.000Z")).toHaveLength(0);
    expect(missions.get("older", owner)?.messages).toHaveLength(1);
  });
  it("never trusts a foreign owner id and stays inside mission scope", () => {
    missions.save(workingMission("m-3"), owner, 0);
    const result = dispatchStarsTrigger(missions, "other-owner", {
      source_id: "event-3",
      kind: "event",
      project_id: null,
      at
    });
    expect(result.applied).toBe(false);
    expect(result.wake).toBe(false);
    expect((missions.get("m-3", owner) as unknown as { version: number }).version).toBe(1);
  });
});
