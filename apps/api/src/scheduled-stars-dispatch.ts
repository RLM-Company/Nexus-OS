import { createHash } from "node:crypto";
import { createStarsMission, nextDispatchAt } from "@cosmora/core";
import {
  ScheduledDispatchError,
  type ScheduledDispatch,
  type ScheduledDispatchStore,
  type StarsMissionStore
} from "@cosmora/db";

export function scheduledStarsMissionId(item: ScheduledDispatch): string {
  const occurrence = item.mode === "once" ? item.id : JSON.stringify([item.id, item.due_at]);
  return "scheduled-mission-" + createHash("sha256").update(occurrence).digest("hex");
}

export function dispatchScheduledStars(
  schedules: ScheduledDispatchStore,
  stars: StarsMissionStore,
  item: ScheduledDispatch,
  now: string
): string | null {
  const missionId = scheduledStarsMissionId(item);
  if (item.kind !== "team_task" || !item.project_id) return null;
  if (item.status === "dispatched") return stars.get(missionId, item.owner_id) ? missionId : null;
  if (item.payload.text.length > 4000) throw new ScheduledDispatchError("INVALID_INPUT");
  const mission = createStarsMission({
    id: missionId,
    team_scope: item.project_id,
    goal: item.payload.text
  });
  const persisted = schedules.completeTeamOccurrence(
    item,
    nextDispatchAt(item.mode, item.due_at, now),
    now,
    () => {
      if (stars.get(missionId, item.owner_id)) throw new ScheduledDispatchError("CONFLICT");
      stars.save(mission, item.owner_id, 0);
    }
  );
  return persisted ? missionId : null;
}
