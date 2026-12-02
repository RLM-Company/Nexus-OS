import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  openDatabase,
  runMigrations,
  DeveloperApiStore,
  DeveloperApiError,
  ProjectStore
} from "../src/index.js";

const setup = async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  return { db, store: new DeveloperApiStore(db.sqlite) };
};

it("issues a hashed key, shows it once, enforces scopes and revocation", async () => {
  const { db, store } = await setup();
  try {
    const issued = store.issue("owner-a", ["chat.read", "chat.write"], 60_000);
    expect(issued.token).toMatch(/^cdev_[A-Za-z0-9_-]+$/);
    const resolved = store.resolve(issued.token);
    expect(resolved).toMatchObject({ owner_id: "owner-a", key_id: issued.key_id });
    expect(resolved.scopes).toEqual(["chat.read", "chat.write"]);
    expect(() => store.resolve("cdev_wrong")).toThrow(DeveloperApiError);
    expect(() => store.requireScope(issued.key_id, "tasks.write")).toThrow("SCOPE_DENIED");
    const view = store.list("owner-a")[0]!;
    expect(view).not.toHaveProperty("token");
    expect(view).not.toHaveProperty("token_hash");
    store.revoke("owner-a", issued.key_id);
    expect(() => store.resolve(issued.token)).toThrow("KEY_REVOKED");
  } finally {
    db.close();
  }
});

it("replays a task after a lost response without creating a second one", async () => {
  const { db, store } = await setup();
  try {
    const input = { goal: "Подготовить отчёт", client_request_id: "client-1" };
    const first = store.createTask("owner-a", "dk_1", input);
    const replay = store.createTask("owner-a", "dk_1", input);
    expect(replay.task_id).toBe(first.task_id);
    expect(store.listTasks("owner-a")).toHaveLength(1);
    expect(() => store.createTask("owner-a", "dk_1", { ...input, goal: "Другой отчёт" })).toThrow(
      "TASK_CONFLICT"
    );
    const completed = store.setTaskStatus("owner-a", first.task_id, "completed", "report.md");
    expect(completed.status).toBe("completed");
    expect(completed.result_file).toBe("report.md");
  } finally {
    db.close();
  }
});

it("isolates idempotency by key, retains legacy requests and never resurrects terminal tasks", async () => {
  const { db, store } = await setup();
  try {
    const input = { goal: "Prepare report", client_request_id: "legacy-client" };
    const first = store.createTask("owner-a", "key-a", input);
    db.sqlite
      .prepare("UPDATE developer_api_tasks SET client_request_id=? WHERE task_id=?")
      .run(input.client_request_id, first.task_id);
    expect(store.createTask("owner-a", "key-a", input).task_id).toBe(first.task_id);
    const second = store.createTask("owner-a", "key-b", input);
    expect(second.task_id).not.toBe(first.task_id);
    expect(store.listTasks("owner-a", "key-b").map((t) => t.task_id)).toEqual([second.task_id]);
    expect(() => store.taskForKey("owner-a", "key-b", first.task_id)).toThrow("TASK_NOT_FOUND");
    expect(store.getTask("owner-a", first.task_id)).not.toHaveProperty("request_hash");
    store.setTaskStatus("owner-a", first.task_id, "cancelled");
    expect(store.setTaskStatus("owner-a", first.task_id, "completed", "result.md").status).toBe(
      "cancelled"
    );
  } finally {
    db.close();
  }
});

it("allows paging past waiting tasks instead of starving later bindings", async () => {
  const { db, store } = await setup();
  try {
    for (let i = 0; i < 101; i++)
      store.createTask("owner-a", "key-a", {
        project_id: "project-a",
        goal: "Prepare report",
        client_request_id: "client-" + i
      });
    const first = store.pendingTaskBindings();
    const next = store.pendingTaskBindings(first.at(-1)!.task_id);
    expect(first).toHaveLength(100);
    expect(next).toHaveLength(1);
    expect(new Set([...first, ...next].map((t) => t.task_id)).size).toBe(101);
    expect(store.pendingTaskBindings(next[0]!.task_id)).toEqual([]);
  } finally {
    db.close();
  }
});

it("stores webhook subscriptions and deduplicates signed deliveries", async () => {
  const { db, store } = await setup();
  try {
    const { subscription, secret } = store.subscribe("owner-a", "https://client.example/hooks", [
      "task.completed"
    ]);
    expect(secret).toMatch(/^whsec_/);
    expect(store.subscriptions("owner-a")).toHaveLength(1);
    expect(store.signingKey(subscription.webhook_id)?.length).toBe(32);
    expect(
      store.recordDelivery(
        "owner-a",
        subscription.webhook_id,
        "task.completed",
        { task_id: "t1" },
        1
      )
    ).toBe(true);
    expect(
      store.recordDelivery(
        "owner-a",
        subscription.webhook_id,
        "task.completed",
        { task_id: "t1" },
        1
      )
    ).toBe(false);
    store.revokeWebhook("owner-a", subscription.webhook_id);
    expect(store.subscriptions("owner-a")).toHaveLength(0);
    expect(store.signingKey(subscription.webhook_id)).toBeNull();
  } finally {
    db.close();
  }
});

it("recovers a delivery after process loss and fences expired leases and revoked keys", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "kosmora-webhook-outbox-"));
  const file = join(temporary, "outbox.sqlite");
  let db = openDatabase(file);
  try {
    await runMigrations(db);
    const store = new DeveloperApiStore(db.sqlite);
    const owner = "owner-a";
    const project = "project-a";
    new ProjectStore(db.sqlite).createEmptyProject(project, "Webhook fixture", owner);
    const key = store.issue(owner, ["webhooks.write", "tasks.write"], 120_000);
    const { subscription } = store.subscribe(
      owner,
      "https://client.example/hooks",
      ["task.completed"],
      new Date(),
      key.key_id
    );
    const task = store.createTask(owner, key.key_id, {
      project_id: project,
      goal: "Prepare report",
      client_request_id: "restart"
    });
    store.setTaskStatus(owner, task.task_id, "completed", "report.md");
    store.setTaskStatus(owner, task.task_id, "completed", "report.md");
    const now = new Date();
    const first = store.claimWebhook(now)!;
    expect(first.attempt).toBe(1);
    expect(store.webhookTarget(first, now)?.url).toBe("https://client.example/hooks");

    db.close();
    db = openDatabase(file);
    const resumed = new DeveloperApiStore(db.sqlite);
    expect(resumed.claimWebhook(new Date(now.getTime() + 29_999))).toBeNull();
    const recoveredAt = new Date(now.getTime() + 30_001);
    const second = resumed.claimWebhook(recoveredAt)!;
    expect(second).toMatchObject({
      delivery_id: first.delivery_id,
      payload_json: first.payload_json,
      attempt: 2
    });
    expect(second.lease_id).not.toBe(first.lease_id);
    resumed.finishWebhook(first, { status: 204, error: null, retry: false }, recoveredAt);
    expect(resumed.webhookDeliveries(owner, key.key_id, subscription.webhook_id)).toMatchObject([
      { attempt: 2, status: "pending" }
    ]);

    resumed.revoke(owner, key.key_id, recoveredAt);
    expect(resumed.webhookTarget(second, recoveredAt)).toBeNull();
    resumed.finishWebhook(
      second,
      { status: null, error: "GRANT_UNAVAILABLE", retry: false },
      recoveredAt
    );
    expect(resumed.webhookDeliveries(owner, key.key_id, subscription.webhook_id)).toMatchObject([
      {
        delivery_id: first.delivery_id,
        attempt: 2,
        status: "failed",
        last_error: "GRANT_UNAVAILABLE"
      }
    ]);
  } finally {
    db.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});
