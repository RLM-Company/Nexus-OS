/**
 * #06 Stars automation ticker leaf.
 *
 * Scans saved missions with cheap checks only (no model, no network, no clock
 * loop) and applies due triggers through the idempotent dispatch leaf. The
 * canonical AutomationScheduler remains the owner of the server timer; this
 * function is called from the existing tick seam and is safe to call on every
 * tick or after a restart.
 *
 * Rules:
 * - a working mission with an owner question produces one `awaiting_owner`
 *   wake per UTC day; a repeated call reuses the same occurrence key;
 * - a working mission whose dependencies are all terminal produces one
 *   `condition` wake per UTC day;
 * - completed/cancelled/paused missions never wake;
 * - dependencies that are missing or unfinished keep the mission waiting.
 */
import type { StarsMissionStore } from "@cosmora/db";
import { dispatchStarsTrigger } from "./stars-trigger-dispatch.js";
import type { StarsTriggerDispatchResult } from "./stars-trigger-dispatch.js";

export function tickStarsAutomation(
  missions: StarsMissionStore,
  ownerIds: readonly string[],
  nowIso: string
): StarsTriggerDispatchResult[] {
  const date = nowIso.slice(0, 10);
  const results: StarsTriggerDispatchResult[] = [];
  for (const ownerId of ownerIds) {
    for (const stored of missions.list(ownerId)) {
      const mission = stored as unknown as {
        id: string;
        stage: string;
        question: string | null;
        dependencies: Record<string, string[]>;
      };
      if (!["working", "verifying"].includes(mission.stage)) continue;
      const all = missions.list(ownerId) as unknown as Array<{
        id: string;
        stage: string;
      }>;
      const byId = new Map(all.map((item) => [item.id, item.stage]));
      const waiting = Object.values(mission.dependencies ?? {})
        .flat()
        .filter((id) => !["completed", "cancelled"].includes(byId.get(id) ?? ""));
      if (waiting.length > 0) continue;
      const kind = mission.question ? "awaiting_owner" : "condition";
      const sourceId = `${kind}:${mission.id}:${date}`;
      results.push(
        dispatchStarsTrigger(
          missions,
          ownerId,
          {
            source_id: sourceId,
            kind: mission.question ? ("condition" as const) : ("event" as const),
            project_id: null,
            mission_id: mission.id,
            at: nowIso,
            ...(mission.question ? { condition: "awaiting_owner" } : {})
          },
          nowIso
        )
      );
    }
  }
  return results;
}
