import { createHash } from "node:crypto";

/** Stars-specific manager orchestration policy.
 *
 * The root mission state machine, WorkDAG and work coordinator stay untouched.
 * This module decides WHICH action a manager takes next from the durable
 * mission + DAG snapshot: clarify, plan, assign, verify, correct, replace,
 * resume. It never pretends a tool ran - execution remains in
 * ManagerWorkCoordinator and artifacts in WorkDagStore.
 */

export type StarsManagerSnapshot = {
  mission: {
    id: string;
    stage: string;
    version: number;
    brief: unknown;
    agents: Array<{ id: string; status: string; replaced_by: string | null }>;
    results: Array<{ agent_id: string; status: string }>;
    verification: Array<{ agent_id: string; verdict: string }>;
  };
  graph: null | {
    nodes: Array<{
      id: string;
      status: string;
      attempts: Array<{ repair?: unknown }>;
      blocked_reason: string | null;
    }>;
  };
};

export type StarsManagerAction =
  | { type: "clarify"; question: string; reason: string }
  | { type: "plan"; criteria: string[]; reason: string }
  | { type: "assign"; agent: string; zone: string; reason: string }
  | { type: "run"; nodes: string[]; reason: string }
  | { type: "verify"; agent: string; reason: string }
  | { type: "correct"; node: string; reason: string }
  | { type: "replace"; from: string; to: string; reason: string }
  | { type: "resume"; cursor: string; reason: string }
  | { type: "accept"; reason: string };

export type StarsManagerDecision = {
  action: StarsManagerAction;
  /** Stable cursor persisted by the caller; equal cursor means no work lost. */
  cursor: string;
};

const digest = (value: unknown): string =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null))
    .digest("hex")
    .slice(0, 24);

/** Decide the next manager step. Deterministic so a manager restart reaches
 * the same cursor and skips already completed sub-work. */
export function nextStarsManagerStep(snapshot: StarsManagerSnapshot): StarsManagerDecision {
  const { mission, graph } = snapshot;
  const cursor = digest({
    id: mission.id,
    version: mission.version,
    brief: mission.brief,
    graph: graph?.nodes.map((node) => [node.id, node.status, node.attempts.length]) ?? []
  });

  const decide = (action: StarsManagerAction): StarsManagerDecision => ({ action, cursor });

  if (!mission.brief)
    return decide({ type: "clarify", question: "Нужна цель и критерии", reason: "EMPTY_BRIEF" });

  const failed = graph?.nodes.find((node) => node.status === "failed") ?? null;
  const cancelled = graph?.nodes.find((node) => node.status === "cancelled") ?? null;

  if (failed || cancelled) {
    const node = failed ?? cancelled!;
    const retried = node.attempts.some((attempt) => attempt.repair);
    if (retried) {
      const owner =
        mission.agents.find((agent) => agent.status === "failed") ??
        mission.agents.find((agent) => !agent.replaced_by);
      const successor = mission.agents.find(
        (agent) => agent.id !== owner?.id && agent.status === "assigned" && !agent.replaced_by
      );
      if (successor && owner)
        return decide({
          type: "replace",
          from: owner.id,
          to: successor.id,
          reason: "REPEATED_FAILURE"
        });
      return decide({
        type: "clarify",
        question: "Нужен заменяющий исполнитель после повторной ошибки",
        reason: "NO_SUCCESSOR"
      });
    }
    return decide({
      type: "correct",
      node: node.id,
      reason: failed ? "CRITIC_REJECTED" : "CANCELLED_STEP"
    });
  }

  const pending =
    graph?.nodes.filter((node) => node.status === "pending" || node.status === "blocked") ?? [];
  if (pending.length)
    return decide({ type: "run", nodes: pending.map((node) => node.id), reason: "PENDING_WORK" });

  const unreviewed = mission.results.filter(
    (result) =>
      result.status === "completed" &&
      !mission.verification.some((item) => item.agent_id === result.agent_id)
  );
  if (unreviewed.length)
    return decide({ type: "verify", agent: unreviewed[0]!.agent_id, reason: "UNVERIFIED_RESULT" });

  if (
    mission.stage === "working" &&
    mission.results.length &&
    mission.verification.length >= mission.results.length
  )
    return decide({ type: "accept", reason: "ALL_RESULTS_VERIFIED" });

  if (!mission.agents.length)
    return decide({ type: "assign", agent: "chief", zone: "plan", reason: "NO_MANAGER" });

  return decide({
    type: "plan",
    criteria: ["результат существует", "результат проверен"],
    reason: "READY_TO_PLAN"
  });
}

/** Only the problematic subtree is repeated: completed nodes keep their
 * attempts and artifacts; a replacement inherits no personal memory. */
export function recoveryScope(snapshot: StarsManagerSnapshot): string[] {
  const graph = snapshot.graph;
  if (!graph) return [];
  const broken = graph.nodes.filter((node) => ["failed", "cancelled"].includes(node.status));
  if (broken.length) return broken.map((node) => node.id);
  return graph.nodes
    .filter((node) => node.status === "pending" || node.status === "blocked")
    .map((node) => node.id);
}
