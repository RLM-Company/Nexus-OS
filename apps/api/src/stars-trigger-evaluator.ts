/**
 * #06 Stars trigger evaluation leaf.
 *
 * Turns a stored Stars wake spec into a decision using the canonical
 * `shouldWakeStars` from @cosmora/core. Pure function: no timer, no model call,
 * no side effect. A scheduler tick passes a snapshot of saved missions; only an
 * explicit `wake:true` may start a mission through the existing dispatch path.
 * Waiting for a condition/dependency is cheap by design: re-evaluation happens
 * on the scheduler tick or on an injected event.
 *
 * External actions are never started here: this only decides whether a Stars
 * mission should wake. Permission checks and confirmation gates stay with their
 * existing owners (#3 execution, policy-engine, #1 root routes).
 */
import {
  shouldWakeStars,
  type StarsMission,
  type StarsWakeDecision,
  type StarsWakeInput
} from "@cosmora/core";

export type StarsTriggerSpec = {
  /** Stable id of the automation that requested the wake. */
  source_id: string;
  kind: "event" | "schedule" | "condition";
  project_id: string | null;
  mission_id?: string;
  at: string;
  condition?: "all_verified" | "pending_result" | "awaiting_owner";
  /** Dependency ids that must be terminal before a wake is allowed. */
  wait_for?: string[];
};

export type StarsTriggerEvaluation = {
  source_id: string;
  decisions: StarsWakeDecision[];
  wake: boolean;
  /** True when dependencies are not finished yet. */
  waiting: boolean;
  reason: string;
  mission_id: string | null;
};

const terminal = (stage: string): boolean => ["completed", "cancelled"].includes(stage);

/** Dependency ids resolve against known missions; unknown ids stay pending. */
export function evaluateStarsTrigger(
  spec: StarsTriggerSpec,
  missions: readonly StarsMission[],
  nowIso: string = spec.at
): StarsTriggerEvaluation {
  const input: StarsWakeInput = {
    kind: spec.kind,
    source_id: spec.source_id,
    project_id: spec.project_id,
    ...(spec.mission_id ? { mission_id: spec.mission_id } : {}),
    at: nowIso,
    ...(spec.condition ? { condition: spec.condition } : {})
  };
  const candidates = spec.mission_id
    ? missions.filter((mission) => mission.id === spec.mission_id)
    : missions;
  const decisions = candidates.map((mission) => shouldWakeStars(mission, input));
  const waitingFor = spec.wait_for ?? [];
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const unresolved = waitingFor.filter((id) => {
    const dependency = byId.get(id);
    return !dependency || !terminal(dependency.stage);
  });
  const waiting = unresolved.length > 0;
  const decision = decisions.find((candidate) => candidate.wake);
  const wake = !waiting && Boolean(decision);
  return {
    source_id: spec.source_id,
    decisions,
    wake,
    waiting,
    reason: waiting
      ? `waiting_for:${unresolved.join(",")}`
      : decision
        ? decision.reason
        : (decisions[0]?.reason ?? "no_mission"),
    mission_id: wake ? (decision?.mission_id ?? null) : null
  };
}

/** Stable idempotency key for one trigger occurrence. Repeated events/restarts reuse it. */
export function starsTriggerOccurrenceKey(spec: StarsTriggerSpec): string {
  return `stars-trigger:${spec.source_id}:${spec.kind}:${spec.at}:${spec.mission_id ?? "*"}`;
}
