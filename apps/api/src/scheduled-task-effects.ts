import { spawn } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import type { GeneralChatStore, ScheduledDispatchStore } from "@cosmora/db";
import type { GithubIntegration } from "./github-integration.js";
import { normalizedEmail } from "./registration-store.js";
import { observeScheduledGithub } from "./scheduled-github-watch.js";

export type TaskMailer = (recipient: string) => Promise<void>;
const safeMailbox = (value: string): string | null => {
  const email = normalizedEmail(value);
  return email && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z0-9-]+$/i.test(email)
    ? email
    : null;
};

/** Fixed headers/body; never send chat contents or allow a model to select a recipient. */
export function configuredTaskMailer(
  path: string | undefined,
  from: string | undefined,
  origin: string
): TaskMailer | undefined {
  const sender = from ? safeMailbox(from) : null;
  if (!path?.startsWith("/") || !sender) return undefined;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password)
    return undefined;
  const href = origin + "/notifications";
  return (to) =>
    new Promise<void>((resolve, reject) => {
      const recipient = safeMailbox(to);
      if (!recipient || /[\r\n]/.test(recipient) || /[\r\n]/.test(sender)) {
        reject(Error("INVALID_RECIPIENT"));
        return;
      }
      const child = spawn(path, ["-t", "-i"], { stdio: ["pipe", "ignore", "ignore"] });
      const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
      child.stdin.on("error", () => undefined);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(Error("MAIL_SUBMISSION_UNKNOWN"));
      });
      child.stdin.end(
        `From: ${sender}\r\nTo: ${recipient}\r\nSubject: Kosmora task notification\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nA scheduled task has an update. Open your account to view it: ${href}\r\n`
      );
    });
}

/** External observations and mail use the existing scheduler's tick, not an independent timer. */
export class ScheduledTaskEffects {
  private readonly pending = new Map<string, Set<Promise<void>>>();
  constructor(
    private readonly options: {
      sql: DatabaseSync;
      schedules: ScheduledDispatchStore;
      chats: GeneralChatStore;
      github: GithubIntegration;
      stopped: () => boolean;
      mailer?: TaskMailer;
      now?: () => string;
    }
  ) {}

  private track(owner: string, work: () => Promise<void>): Promise<void> {
    const { schedules, stopped } = this.options;
    if (stopped() || !schedules.automaticWritable(owner)) return Promise.resolve();
    const tasks = this.pending.get(owner) ?? new Set<Promise<void>>();
    this.pending.set(owner, tasks);
    const task = Promise.resolve().then(() => {
      if (!stopped() && schedules.automaticWritable(owner)) return work();
    });
    tasks.add(task);
    return task.finally(() => {
      tasks.delete(task);
      if (!tasks.size) this.pending.delete(owner);
    });
  }

  async quiesce(owner: string): Promise<void> {
    await Promise.allSettled([...(this.pending.get(owner) ?? [])]);
  }

  async tick(now: string): Promise<void> {
    const { schedules, chats, github, stopped } = this.options;
    if (stopped()) return;
    const watch = schedules.dueAutomatic(now, true).slice(0, 4);
    await Promise.allSettled(
      watch.map((item) =>
        this.track(item.owner_id, () =>
          observeScheduledGithub(schedules, chats, github, item, now, stopped)
        )
      )
    );
    await Promise.allSettled(
      schedules
        .dueEmails()
        .map((entry) => this.track(entry.owner_id, () => this.deliver(entry.id, entry.owner_id)))
    );
  }

  private async deliver(id: string, owner: string): Promise<void> {
    const { sql, schedules, stopped, mailer } = this.options;
    const now = this.options.now ?? (() => new Date().toISOString());
    if (stopped() || !schedules.claimEmail(id, owner, now())) return;
    try {
      // Only the current confirmed account address, never an address in the task text.
      const account = sql
        .prepare("SELECT email FROM auth_accounts WHERE owner_id=? AND verified_at IS NOT NULL")
        .get(owner) as { email?: string } | undefined;
      const to = account?.email ? safeMailbox(account.email) : null;
      if (!to || !mailer || stopped() || !schedules.automaticWritable(owner)) {
        schedules.finishEmail(id, owner, "unavailable", now());
        return;
      }
      await mailer(to);
      schedules.finishEmail(id, owner, "submitted", now());
    } catch {
      // A transport failure may mean acceptance already occurred. No automatic resend.
      schedules.finishEmail(id, owner, "uncertain", now());
    }
  }
}
