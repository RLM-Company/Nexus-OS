import { describe, expect, it } from "vitest";
import {
  applyStarsMissionEvent,
  createStarsMission,
  createStarsOrg,
  StarsRunnerConflict,
  transferRunnerLease,
  type StarsOrgNode,
  type StarsRunnerLease
} from "../src/index.js";

const at = "2026-11-28T12:00:00.000Z";
const orgNode = (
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

describe("conflict arbitration", () => {
  it("records the decision verbatim, clears the stop reason and resumes work", () => {
    let state = createStarsMission({ id: "m-arbitration", team_scope: "team" });
    state = applyStarsMissionEvent(state, {
      type: "brief",
      goal: "Свести смету",
      author: "owner",
      responsible: "sub",
      expected_version: state.version
    });
    state = applyStarsMissionEvent(state, {
      type: "plan",
      agents: [
        { id: "mgr", role: "manager", task: "руководить", context_scopes: ["team"] },
        { id: "ex1", role: "executor", task: "смета А", context_scopes: ["team"] },
        { id: "ex2", role: "executor", task: "смета Б", context_scopes: ["team"] }
      ],
      dependencies: { ex2: ["ex1"] },
      expected_version: state.version
    });
    state = applyStarsMissionEvent(state, {
      type: "conflict",
      from: "mgr",
      text: "Использовать поставщика А",
      expected_version: state.version
    });
    expect(state.stage).toBe("paused");
    expect(state.stop_reason).toBe("CONFLICTING_INSTRUCTIONS");

    // Arbitration without a recorded source is refused.
    const refused = applyStarsMissionEvent(state, {
      type: "resolve",
      actor: "owner",
      decision: "не указано",
      chosen_from: "unknown-agent",
      expected_version: state.version
    });
    expect(refused.stage).toBe("paused");

    state = applyStarsMissionEvent(state, {
      type: "resolve",
      actor: "owner",
      decision: "Работать по указанию mgr: поставщик А",
      chosen_from: "mgr",
      expected_version: state.version
    });
    expect(state.stage).toBe("working");
    expect(state.stop_reason).toBeNull();
    expect(state.conflicts).toHaveLength(1);
    expect(state.history.some((entry) => entry.includes("resolved by owner"))).toBe(true);
    expect(state.resolution).toMatchObject({ actor: "owner", chosen_from: "mgr" });
    expect(state.resolution?.decision).toContain("поставщик А");
  });
});

describe("runner transfer local to remote", () => {
  const lease = (
    id: string,
    runner: "local" | "remote",
    status: StarsRunnerLease["status"]
  ): StarsRunnerLease => ({
    lease_id: id,
    runner,
    task_id: "task-1",
    holder: "agent-1",
    expires_at: new Date(Date.now() + 3600000).toISOString(),
    heartbeat_at: null,
    status,
    artifacts: [],
    checkpoint: null
  });

  it("moves one active lease to the target, strips device and secret fields", () => {
    const source = { ...lease("lease-local", "local", "active"), checkpoint: "sha256:abc" };
    const target = lease("lease-remote", "remote", "requested");
    const result = transferRunnerLease({
      source,
      target,
      active: [source, target],
      checkpoint: {
        completed_steps: ["read", "compute"],
        nested: { credentials: "never-copy" },
        device_handle: "cursor-7",
        credentials: { token: "must-not-travel" },
        secrets: ["secret-1"],
        environment_payload: { local_dir: "C:/tmp/work" },
        access_token: "must-not-travel"
      }
    });
    expect(result.source.status).toBe("cancelled");
    expect(result.target.status).toBe("active");
    expect(result.checkpoint).toEqual({ completed_steps: ["read", "compute"] });
    expect(JSON.stringify(result.checkpoint)).not.toContain("token");
  });

  it("refuses a checkpoint for another task or structured step payloads", () => {
    const source = lease("src", "local", "active"),
      target = lease("dst", "remote", "requested");
    for (const checkpoint of [
      { task_id: "other", completed: [] },
      { completed: [{ data: 1 }] },
      { completed: [], completed_steps: ["conflict"] }
    ]) {
      expect(() =>
        transferRunnerLease({ source, target, active: [source, target], checkpoint })
      ).toThrow("INVALID_CHECKPOINT");
    }
  });
  it("refuses a second active lease or a non-active source", () => {
    const source = lease("lease-a", "local", "active");
    const other = lease("lease-b", "local", "active");
    const target = lease("lease-c", "remote", "requested");
    expect(() =>
      transferRunnerLease({ source, target, active: [source, other, target], checkpoint: null })
    ).toThrow(StarsRunnerConflict);
    const done = lease("lease-a", "local", "cancelled");
    expect(() =>
      transferRunnerLease({ source: done, target, active: [target], checkpoint: null })
    ).toThrow(StarsRunnerConflict);
  });

  it("refuses to transfer into an already active lease", () => {
    const source = lease("lease-a", "local", "active");
    const busyTarget = { ...lease("lease-b", "remote", "active") };
    expect(() =>
      transferRunnerLease({
        source,
        target: busyTarget,
        active: [source, busyTarget],
        checkpoint: null
      })
    ).toThrow(StarsRunnerConflict);
  });

  it("keeps hierarchy roles for a two-project team through the org snapshot", () => {
    const org = createStarsOrg("team", [
      orgNode("owner", "owner", null, [], []),
      orgNode("mgr", "chief", "owner", ["plan", "verify"], []),
      orgNode("sub-a", "submanager", "mgr", ["zone-a"], ["proj-a"]),
      orgNode("sub-b", "submanager", "mgr", ["zone-b"], ["proj-b"]),
      orgNode("ex-a1", "executor", "sub-a", ["zone-a"], ["proj-a"]),
      orgNode("ex-b1", "executor", "sub-b", ["zone-b"], ["proj-b"])
    ]);
    expect(org.nodes).toHaveLength(6);
    expect(org.version).toBe(1);
    expect(org.nodes.find((agent) => agent.id === "mgr")?.role).toBe("chief");
    expect(org.nodes.filter((agent) => agent.role === "submanager")).toHaveLength(2);
  });
});
