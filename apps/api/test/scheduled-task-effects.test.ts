import { GeneralChatStore, ScheduledDispatchStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it, vi } from "vitest";
import { GithubIntegration } from "../src/github-integration.js";
import { observeScheduledGithub } from "../src/scheduled-github-watch.js";
import { ScheduledTaskEffects } from "../src/scheduled-task-effects.js";
import { RegistrationStore } from "../src/registration-store.js";

it("observes only the configured run and SHA, defers until terminal and never repeats success", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const store = new ScheduledDispatchStore(db.sqlite);
    const chats = new GeneralChatStore(db.sqlite);
    const head = "a".repeat(40);
    let status = "in_progress";
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: 42,
            name: "CI",
            head_sha: head,
            status,
            conclusion: status === "completed" ? "success" : null,
            updated_at: "2026-12-08T10:00:00.000Z"
          })
        )
      )
    );
    const github = new GithubIntegration({
      token: "fixture-key",
      ownerId: "owner",
      fetchImplementation: fetcher
    });
    const item = store.create({
      ownerId: "owner",
      clientRequestId: "watch",
      chatId: null,
      projectId: null,
      kind: "message",
      mode: "once",
      dueAt: "2026-12-08T10:00:00.000Z",
      payload: {
        text: "CI complete",
        automatic: "reminder",
        github_run_id: 42,
        github_head_sha: head,
        until_at: "2026-12-08T11:00:00.000Z"
      }
    });
    expect(store.dueAutomatic(item.due_at)).toEqual([]);
    await observeScheduledGithub(store, chats, github, item, item.due_at, () => false);
    expect(store.occurrences("owner")).toEqual([]);
    const next = store.get(item.id, "owner")!;
    expect(next.due_at).toBe("2026-12-08T10:01:00.000Z");
    status = "completed";
    await observeScheduledGithub(store, chats, github, next, next.due_at, () => false);
    expect(store.occurrences("owner")[0]).toMatchObject({ state: "reminded" });
    expect(store.dueAutomatic(next.due_at, true)).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});
it("sends a generic notification only once to the verified account", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const registration = new RegistrationStore(db.sqlite);
    const token = registration.requestEmailVerification(
      "owner@example.com",
      "long-password-test-123"
    )!;
    const owner = registration.confirmEmail(token)!;
    const schedules = new ScheduledDispatchStore(db.sqlite);
    const chats = new GeneralChatStore(db.sqlite);
    const now = "2026-12-08T10:00:00.000Z";
    const item = schedules.create({
      ownerId: owner,
      clientRequestId: "email-reminder",
      chatId: null,
      projectId: null,
      kind: "message",
      mode: "once",
      dueAt: now,
      payload: { text: "Private task", automatic: "reminder", email_notify: true }
    });
    const occurrence = schedules.beginAutomatic(item, now)!;
    schedules.finishAutomatic(item, occurrence, "reminded", null, now);
    const mailer = vi.fn<(to: string) => Promise<void>>().mockResolvedValue(undefined);
    const effects = new ScheduledTaskEffects({
      sql: db.sqlite,
      schedules,
      chats,
      github: new GithubIntegration(),
      stopped: () => false,
      mailer
    });
    await effects.tick(now);
    await effects.tick(now);
    expect(mailer).toHaveBeenCalledExactlyOnceWith("owner@example.com");
    expect(schedules.occurrences(owner)[0]).toMatchObject({ mail_state: "submitted" });
  } finally {
    db.close();
  }
});

it("rejects successful CI for a different SHA without dispatching a chat", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const schedules = new ScheduledDispatchStore(db.sqlite);
    const chats = new GeneralChatStore(db.sqlite);
    const now = "2026-12-11T00:00:00.000Z";
    const fetcher = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: 42,
            name: "CI",
            head_sha: "b".repeat(40),
            status: "completed",
            conclusion: "success",
            updated_at: now
          })
        )
      )
    );
    const github = new GithubIntegration({
      token: "fixture-key",
      ownerId: "owner",
      fetchImplementation: fetcher
    });
    const item = schedules.create({
      ownerId: "owner",
      clientRequestId: "watch-wrong-sha",
      chatId: null,
      projectId: null,
      kind: "message",
      mode: "once",
      dueAt: now,
      payload: {
        text: "CI complete",
        automatic: "reminder",
        github_run_id: 42,
        github_head_sha: "a".repeat(40),
        until_at: "2026-12-11T01:00:00.000Z"
      }
    });
    await observeScheduledGithub(schedules, chats, github, item, now, () => false);
    await observeScheduledGithub(schedules, chats, github, item, now, () => false);
    expect(schedules.occurrences("owner")).toHaveLength(1);
    expect(schedules.occurrences("owner")[0]).toMatchObject({
      state: "failed",
      error_code: "GITHUB_SHA_MISMATCH"
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});
