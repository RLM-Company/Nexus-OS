import { createHash } from "node:crypto";
import { createStarsMission, nextAutomationDueAt, nextDispatchAt } from "@cosmora/core";
import {
  ScheduledDispatchError,
  type ScheduledDispatch,
  type ScheduledDispatchStore,
  type StarsMissionStore
} from "@cosmora/db";

export function scheduledStarsMissionId(item: ScheduledDispatch, dueAt = item.due_at): string {
  const occurrence = item.mode === "once" ? item.id : JSON.stringify([item.id, dueAt]);
  return "scheduled-mission-" + createHash("sha256").update(occurrence).digest("hex");
}

export function existingScheduledStarsMissionId(
  stars: StarsMissionStore | undefined,
  item: ScheduledDispatch,
  dueAt = item.due_at
): string | null {
  if (!stars || item.kind !== "team_task" || !item.project_id) return null;
  const id = scheduledStarsMissionId(item, dueAt);
  const mission = stars.get(id, item.owner_id);
  return mission?.id === id && mission.team_scope === item.project_id ? id : null;
}

function nextTeamDueAt(item: ScheduledDispatch, now: string): string | null {
  const { time_zone, until_at, initial_due_at } = item.payload;
  if (item.mode === "once" || (until_at && now >= until_at)) return null;
  let next: string | null;
  if (time_zone) {
    // Anchor the local clock to the original request, including after a DST change.
    const anchor = new Date(initial_due_at ?? item.due_at);
    const localTime = new Intl.DateTimeFormat("en-GB", {
      timeZone: time_zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(anchor);
    // The calendar works in whole minutes. Keep the requested seconds on both
    // sides of the comparison so a late tick cannot skip a still-future run.
    const offset = anchor.getUTCSeconds() * 1000 + anchor.getUTCMilliseconds();
    const minute = nextAutomationDueAt(
      { mode: item.mode, time_zone, local_time: localTime, due_at: item.due_at },
      new Date(Date.parse(now) - offset).toISOString()
    );
    next = minute ? new Date(Date.parse(minute) + offset).toISOString() : null;
  } else {
    next = nextDispatchAt(item.mode, item.due_at, now);
  }
  return next && until_at && next > until_at ? null : next;
}

export function dispatchScheduledStars(
  schedules: ScheduledDispatchStore,
  stars: StarsMissionStore,
  item: ScheduledDispatch,
  now: string
): string | null {
  const projectId = item.project_id;
  if (item.kind !== "team_task" || !projectId) return null;
  if (item.status === "dispatched") return existingScheduledStarsMissionId(stars, item);
  if (item.status === "cancelled" || item.due_at > now) return null;
  const missionId = scheduledStarsMissionId(item);
  const persisted = schedules.completeTeamOccurrence(item, nextTeamDueAt(item, now), now, () => {
    if (item.payload.text.length > 4000) throw new ScheduledDispatchError("INVALID_INPUT");
    if (stars.get(missionId, item.owner_id)) throw new ScheduledDispatchError("CONFLICT");
    const mission = createStarsMission({
      id: missionId,
      team_scope: projectId,
      goal: item.payload.text
    });
    stars.save(mission, item.owner_id, 0);
  });
  return persisted ? missionId : null;
}
