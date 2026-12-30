/**
 * #06 Stars trigger dispatch leaf.
 *
 * Applies an evaluated trigger to an existing Stars mission *without* creating
 * a second mission. The wake is an idempotent `message` event with a stable id
 * derived from `starsTriggerOccurrenceKey`; repeated events and a service
 * restart therefore cannot append the same wake twice. No model call is made
 * here. A saved message is a reminder, never evidence that work has started.
 */
import { applyStarsMissionEvent, type StarsMission } from "@cosmora/core";
import type { StarsMissionStore } from "@cosmora/db";
import {
  evaluateStarsTrigger,
  starsTriggerOccurrenceKey,
  type StarsTriggerEvaluation,
  type StarsTriggerSpec
} from "./stars-trigger-evaluator.js";

export type StarsTriggerDispatchResult = {
  source_id: string;
  wake: boolean;
  waiting: boolean;
  reason: string;
  mission_id: string | null;
  applied: boolean;
  message_id: string | null;
};

/**
 * Evaluate and, if allowed, persist one idempotent wake message.
 * `ownerId` is authoritative from the caller's identity; no `owner_id` from a
 * trigger payload is ever trusted.
 */
export function dispatchStarsTrigger(
  missions: StarsMissionStore,
  ownerId: string,
  spec: StarsTriggerSpec,
  nowIso: string = spec.at,
  // The scheduler already has the owner's snapshot. CAS below protects the
  // same version we evaluated, even if a concurrent edit changes the mission.
  snapshot: readonly StarsMission[] = missions.list(ownerId) as unknown as StarsMission[]
): StarsTriggerDispatchResult {
  const evaluation: StarsTriggerEvaluation = evaluateStarsTrigger(spec, snapshot, nowIso);
  const result: StarsTriggerDispatchResult = {
    source_id: spec.source_id,
    wake: evaluation.wake,
    waiting: evaluation.waiting,
    reason: evaluation.reason,
    mission_id: evaluation.mission_id,
    applied: false,
    message_id: null
  };
  if (!evaluation.wake || !evaluation.mission_id) return result;
  const current = snapshot.find((mission) => mission.id === evaluation.mission_id);
  if (!current) {
    result.reason = "mission_not_found";
    result.wake = false;
    return result;
  }
  const messageId = `trigger:${starsTriggerOccurrenceKey(spec)}`;
  if (current.messages.some((message) => message.text.startsWith(`[${messageId}]`))) {
    result.message_id = messageId;
    result.reason = "already_dispatched";
    return result;
  }
  const next = applyStarsMissionEvent(current, {
    type: "message",
    from:
      current.agents.find((agent) => agent.role === "manager")?.id ??
      current.agents[0]?.id ??
      "manager",
    to:
      current.agents.find((agent) => agent.role === "manager")?.id ??
      current.agents[0]?.id ??
      "manager",
    text: `[${messageId}] Автоматизация ${spec.source_id}: пробуждение по ${spec.kind} (${nowIso}). Проверьте задачу и приложите результат через обычный путь миссии.`,
    expected_version: current.version
  });
  if (next === current) {
    result.wake = false;
    result.reason = "message_not_allowed";
    return result;
  }
  // CAS save: a concurrent owner edit changes the version and the wake is
  // retried on the next tick instead of overwriting their work.
  missions.save(next, ownerId, current.version);
  result.applied = true;
  result.message_id = messageId;
  return result;
}
