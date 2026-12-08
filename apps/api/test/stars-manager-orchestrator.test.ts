import { describe, expect, it } from "vitest";
import {
  nextStarsManagerStep,
  recoveryScope,
  type StarsManagerSnapshot
} from "../src/stars-manager-orchestrator.js";

const base = (overrides: Partial<StarsManagerSnapshot> = {}): StarsManagerSnapshot => ({
  mission: {
    id: "m1",
    stage: "working",
    version: 1,
    brief: "Сверить сметы",
    agents: [{ id: "ex-a", status: "assigned", replaced_by: null }],
    results: [],
    verification: []
  },
  graph: null,
  ...overrides
});

describe("Stars manager orchestration policy", () => {
  it("asks a clarification when the brief is empty", () => {
    const decision = nextStarsManagerStep(base({ mission: { ...base().mission, brief: null } }));
    expect(decision.action).toMatchObject({ type: "clarify" });
  });

  it("plans with explicit criteria before assigning", () => {
    const decision = nextStarsManagerStep(base({ mission: { ...base().mission, agents: [] } }));
    expect(decision.action.type).toBe("assign");
    const plan = nextStarsManagerStep(base());
    expect(plan.action.type).toBe("plan");
    if (plan.action.type === "plan") expect(Array.isArray(plan.action.criteria)).toBe(true);
  });

  it("corrects the exact failed node instead of replaying the whole plan", () => {
    const snapshot = base({
      graph: {
        nodes: [
          { id: "a", status: "completed", attempts: [{}], blocked_reason: null },
          { id: "b", status: "failed", attempts: [{}], blocked_reason: "CRITIC_REJECTED" }
        ]
      }
    });
    expect(nextStarsManagerStep(snapshot).action).toMatchObject({ type: "correct", node: "b" });
    expect(recoveryScope(snapshot)).toEqual(["b"]);
  });

  it("replaces the executor after a repeated failure and keeps completed work", () => {
    const snapshot = base({
      mission: {
        ...base().mission,
        agents: [
          { id: "ex-a", status: "failed", replaced_by: null },
          { id: "ex-b", status: "assigned", replaced_by: null }
        ]
      },
      graph: {
        nodes: [
          { id: "a", status: "completed", attempts: [{}], blocked_reason: null },
          {
            id: "b",
            status: "failed",
            attempts: [{ repair: { reason: "retry-1" } }],
            blocked_reason: "CRITIC_REJECTED"
          }
        ]
      }
    });
    expect(nextStarsManagerStep(snapshot).action).toMatchObject({
      type: "replace",
      from: "ex-a",
      to: "ex-b",
      reason: "REPEATED_FAILURE"
    });
    expect(recoveryScope(snapshot)).toEqual(["b"]);
  });

  it("waits for an explicit successor when none exists", () => {
    const snapshot = base({
      graph: {
        nodes: [
          {
            id: "b",
            status: "failed",
            attempts: [{ repair: {} }],
            blocked_reason: "CRITIC_REJECTED"
          }
        ]
      }
    });
    expect(nextStarsManagerStep(snapshot).action).toMatchObject({
      type: "clarify",
      reason: "NO_SUCCESSOR"
    });
  });

  it("runs only pending nodes, then verifies results, then accepts", () => {
    const pending = base({
      graph: {
        nodes: [
          { id: "a", status: "completed", attempts: [{}], blocked_reason: null },
          { id: "b", status: "pending", attempts: [], blocked_reason: null }
        ]
      }
    });
    expect(nextStarsManagerStep(pending).action).toMatchObject({ type: "run", nodes: ["b"] });

    const unverified = base({
      mission: {
        ...base().mission,
        results: [{ agent_id: "ex-a", status: "completed" }]
      }
    });
    expect(nextStarsManagerStep(unverified).action).toMatchObject({
      type: "verify",
      agent: "ex-a"
    });

    const accepted = base({
      mission: {
        ...base().mission,
        results: [{ agent_id: "ex-a", status: "completed" }],
        verification: [{ agent_id: "ex-a", verdict: "verified" }]
      }
    });
    expect(nextStarsManagerStep(accepted).action).toMatchObject({ type: "accept" });
  });

  it("returns the same cursor after a manager restart with unchanged state", () => {
    const snapshot = base({
      graph: { nodes: [{ id: "b", status: "pending", attempts: [], blocked_reason: null }] }
    });
    expect(nextStarsManagerStep(snapshot).cursor).toBe(nextStarsManagerStep(snapshot).cursor);
    const changed = base({
      mission: { ...base().mission, version: 2 },
      graph: { nodes: [{ id: "b", status: "completed", attempts: [{}], blocked_reason: null }] }
    });
    expect(nextStarsManagerStep(changed).cursor).not.toBe(nextStarsManagerStep(snapshot).cursor);
  });
});
