import {
  GeneralChatBusyError,
  type GeneralChatStore,
  type ScheduledDispatch,
  type ScheduledDispatchStore
} from "@cosmora/db";
import { nextAutomationDueAt, isValidTimeZone } from "@cosmora/core";

export function nextScheduledChatAt(item: ScheduledDispatch, now: string): string | null {
  const zone = item.payload.time_zone ?? "UTC";
  if (!isValidTimeZone(zone)) return null;
  const localTime = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(new Date(item.due_at));
  return nextAutomationDueAt(
    {
      mode: item.payload.interval_minutes ? "interval" : item.mode,
      time_zone: zone,
      local_time: localTime,
      due_at: item.due_at,
      ...(item.payload.interval_minutes ? { interval_minutes: item.payload.interval_minutes } : {}),
      ...(item.payload.until_at ? { until_at: item.payload.until_at } : {})
    },
    now
  );
}

/** One occurrence uses one durable client-message ID, even after a process restart. */
export function dispatchScheduledChat(
  schedules: ScheduledDispatchStore,
  chats: GeneralChatStore,
  item: ScheduledDispatch,
  now: string,
  stopped: () => boolean
): boolean {
  if (!item.payload.automatic || stopped()) return false;
  const occurrence = schedules.beginAutomatic(item, now);
  if (!occurrence || occurrence.state !== "pending") return false;
  const next = nextScheduledChatAt(item, now);
  const existing = chats.findByClientMessageId(occurrence.id, item.owner_id);
  if (existing)
    return schedules.finishAutomatic(item, occurrence, "dispatched", next, now, existing.run.id);
  if (item.payload.until_at && now > item.payload.until_at)
    return schedules.finishAutomatic(
      item,
      occurrence,
      "failed",
      null,
      now,
      null,
      "SCHEDULE_EXPIRED"
    );
  if (item.payload.automatic === "reminder")
    return schedules.finishAutomatic(item, occurrence, "reminded", next, now);
  if (!item.chat_id || !chats.getChat(item.chat_id, item.owner_id))
    return schedules.finishAutomatic(item, occurrence, "failed", null, now, null, "CHAT_NOT_FOUND");
  const current = schedules.get(item.id, item.owner_id);
  if (
    stopped() ||
    !schedules.automaticWritable(item.owner_id) ||
    current?.status !== "ready" ||
    current.due_at !== item.due_at
  )
    return false;
  try {
    const accepted = chats.createMessage(
      item.chat_id,
      item.payload.text,
      occurrence.id,
      item.owner_id,
      [],
      { web_search: Boolean(item.payload.web_search), text_action: null }
    );
    return accepted
      ? schedules.finishAutomatic(item, occurrence, "dispatched", next, now, accepted.run.id)
      : false;
  } catch (error) {
    // Defer a busy chat; do not generate a backlog of paid model calls.
    if (error instanceof GeneralChatBusyError) return false;
    throw error;
  }
}
