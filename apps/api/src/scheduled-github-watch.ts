import type { GeneralChatStore, ScheduledDispatch, ScheduledDispatchStore } from "@cosmora/db";
import type { GithubIntegration } from "./github-integration.js";
import { dispatchScheduledChat } from "./scheduled-chat-dispatch.js";

export async function observeScheduledGithub(
  schedules: ScheduledDispatchStore,
  chats: GeneralChatStore,
  github: GithubIntegration,
  item: ScheduledDispatch,
  now: string,
  stopped: () => boolean
): Promise<void> {
  const id = item.payload.github_run_id;
  if (id === undefined || stopped() || !schedules.automaticWritable(item.owner_id)) return;
  const fail = (code: string) => {
    const occurrence = schedules.beginAutomatic(item, now);
    if (occurrence) schedules.finishAutomatic(item, occurrence, "failed", null, now, null, code);
  };
  if (!github.configured || github.ownerId !== item.owner_id) {
    fail("GITHUB_UNAVAILABLE");
    return;
  }
  if (!item.payload.until_at || now > item.payload.until_at) {
    fail("SCHEDULE_EXPIRED");
    return;
  }
  const allowed = () => {
    const current = schedules.get(item.id, item.owner_id);
    return (
      !stopped() &&
      schedules.automaticWritable(item.owner_id) &&
      current?.due_at === item.due_at &&
      ["scheduled", "ready"].includes(current.status)
    );
  };
  if (!allowed()) return;
  let run: Awaited<ReturnType<GithubIntegration["workflowRun"]>>;
  try {
    run = await github.workflowRun(id, { allowed });
  } catch {
    // Network failure is unknown, never success. Poll again at the bounded cadence.
    if (allowed()) schedules.deferGithub(item, now);
    return;
  }
  if (!allowed()) return;
  if (run.head_sha !== item.payload.github_head_sha) {
    fail("GITHUB_SHA_MISMATCH");
    return;
  }
  if (run.status !== "completed") {
    schedules.deferGithub(item, now);
    return;
  }
  if (run.conclusion !== "success") {
    fail("GITHUB_CI_NOT_SUCCESSFUL");
    return;
  }
  dispatchScheduledChat(schedules, chats, item, now, stopped);
}
