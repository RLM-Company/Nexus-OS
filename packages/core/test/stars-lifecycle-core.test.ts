import { describe, expect, it } from "vitest";
import {
  applyStarsMissionEvent,
  buildStarsHandoff,
  cancelLease,
  createStarsMission,
  createStarsOrg,
  heartbeat,
  requestRunnerLease,
  shouldWakeStars,
  StarsRunnerConflict,
  type StarsOrgNode
} from "../src/index.js";

const at = "2026-11-27T12:00:00.000Z";
const node = (
  id: string,
  role: StarsOrgNode["role"],
  manager_id: string | null,
  zones: string[],
  projects: string[]
): StarsOrgNode => ({
  id,
  role,
  manager_id,
  responsibility_zones: zones,
  project_ids: projects,
  status: "active",
  effective_from: at
});
const mission = () => {
  let state = createStarsMission({ id: "m-lifecycle", team_scope: "team" });
  state = applyStarsMissionEvent(state, {
    type: "brief",
    goal: "Сравнить поставщиков",
    author: "owner",
    responsible: "sub",
    input_versions: ["materials@2"],
    criteria: ["доставка отдельной строкой"],
    acceptance_rules: ["проверка старшим"]
  });
  return applyStarsMissionEvent(state, {
    type: "plan",
    agents: [
      { id: "manager", role: "manager", task: "координировать", context_scopes: ["team"] },
      { id: "alice", role: "executor", task: "извлечь", context_scopes: ["team", "alice-private"] },
      { id: "other", role: "executor", task: "other confidential task", context_scopes: ["team"] }
    ],
    dependencies: {}
  });
};

describe("Stars lifecycle core", () => {
  it("builds a handoff packet with versions, unfinished work and exact scopes", () => {
    const org = createStarsOrg("team", [
      node("chief", "chief", null, ["*"], ["p"]),
      node("sub", "submanager", "chief", ["research"], ["p"]),
      node("alice", "executor", "sub", ["research"], []),
      node("alice2", "executor", "sub", ["research"], []),
      { ...node("paused", "executor", "sub", ["research"], []), status: "paused" }
    ]);
    let state = mission();
    expect(() => buildStarsHandoff(state, org, "alice", "alice2", at)).toThrow(
      "HANDOFF_NOT_ALLOWED"
    );
    state = applyStarsMissionEvent(state, {
      type: "fail",
      agent_id: "alice",
      reason: "PRIVATE_ERROR"
    });
    for (const recipient of ["missing", "paused", "chief", "alice"]) {
      expect(() => buildStarsHandoff(state, org, "alice", recipient, at)).toThrow(
        "HANDOFF_NOT_ALLOWED"
      );
    }
    expect(() =>
      buildStarsHandoff(state, { ...org, team_scope: "foreign" }, "alice", "alice2", at)
    ).toThrow("HANDOFF_NOT_ALLOWED");
    for (const invalid of [
      org.nodes.map((n) => (n.id === "sub" ? { ...n, status: "paused" as const } : n)),
      org.nodes.map((n) => (n.id === "alice2" ? { ...n, manager_id: "chief" } : n)),
      org.nodes.map((n) => (n.id === "alice2" ? { ...n, responsibility_zones: ["other"] } : n)),
      org.nodes.map((n) =>
        n.id === "alice2" ? { ...n, effective_from: "2028-01-01T00:00:00Z" } : n
      )
    ]) {
      expect(() =>
        buildStarsHandoff(state, { ...org, nodes: invalid }, "alice", "alice2", at)
      ).toThrow("HANDOFF_NOT_ALLOWED");
    }
    const packet = buildStarsHandoff(state, org, "alice", "alice2", at);
    expect(packet).toMatchObject({
      format: "kosmora.stars-handoff.v1",
      mission_version: state.version,
      composition_version: 1,
      from: "alice",
      to: "alice2"
    });
    expect(packet.unfinished[0]).toMatchObject({ task: "извлечь", reason: "executor_failed" });
    expect(packet.context_scopes).toEqual(["team"]);
    expect(packet.unfinished).toHaveLength(1);
    expect(JSON.stringify(packet)).not.toMatch(
      /PRIVATE_ERROR|other confidential task|alice-private/
    );
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "other",
      summary: "confidential summary",
      artifact_ref: "confidential-file"
    });
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "other",
      verified_by: "manager",
      verdict: "verified"
    });
    const withHistory = buildStarsHandoff(state, org, "alice", "alice2", at);
    expect(withHistory.completed_results).toEqual([
      {
        agent_id: "other",
        verified_by: "manager",
        verification: "verified",
        summary: "",
        artifact_ref: null
      }
    ]);
    expect(JSON.stringify(withHistory)).not.toContain("confidential");
    expect(state.results[0]?.artifact_ref).toBe("confidential-file");
  });

  it("wakes only for relevant in-progress missions and cheap conditions", () => {
    const state = mission();
    expect(
      shouldWakeStars(state, { kind: "event", source_id: "e", project_id: "team", at }).wake
    ).toBe(true);
    expect(
      shouldWakeStars(state, {
        kind: "condition",
        source_id: "c",
        project_id: "team",
        at,
        condition: "pending_result"
      }).wake
    ).toBe(true);
    const completed = applyStarsMissionEvent(state, { type: "cancel" });
    expect(
      shouldWakeStars(completed, { kind: "event", source_id: "e", project_id: "team", at }).wake
    ).toBe(false);
  });

  it("keeps runner selection explicit with one active lease and cancel", () => {
    const lease = requestRunnerLease({
      lease_id: "lease-1",
      runner: "remote",
      task_id: "task-1",
      holder: "stars-agent",
      expires_at: "2026-11-27T13:00:00.000Z",
      active: []
    });
    expect(lease).toMatchObject({ runner: "remote", status: "requested" });
    expect(heartbeat(lease, at).status).toBe("active");
    expect(() =>
      requestRunnerLease({
        lease_id: "lease-2",
        runner: "local",
        task_id: "task-1",
        holder: "other",
        expires_at: at,
        active: [heartbeat(lease, at)]
      })
    ).toThrow(StarsRunnerConflict);
    expect(cancelLease(heartbeat(lease, at)).status).toBe("cancelled");
  });
});

it("rejects expired, invalid and regressing lease signals", () => {
  const lease = requestRunnerLease({
    lease_id: "l",
    runner: "local",
    task_id: "t",
    holder: "pc",
    active: [],
    expires_at: "2026-11-27T12:01:00Z"
  });
  const active = heartbeat(lease, at);
  for (const invalid of [lease.expires_at, "bad", "2026-11-27T11:59:59Z"])
    expect(() => heartbeat(active, invalid)).toThrow("LEASE_NOT_ACTIVE");
});

it("does not allocate a second pending lease for the same task or reuse a lease id", () => {
  const spec = {
    lease_id: "lease",
    runner: "local" as const,
    task_id: "mission",
    holder: "desktop",
    expires_at: "2026-11-27T12:05:00Z"
  };
  const pending = requestRunnerLease({ ...spec, active: [] });
  expect(() => requestRunnerLease({ ...spec, lease_id: "other", active: [pending] })).toThrow(
    "DOUBLE_LEASE"
  );
  expect(() => requestRunnerLease({ ...spec, task_id: "other", active: [pending] })).toThrow(
    "DOUBLE_LEASE"
  );
});
