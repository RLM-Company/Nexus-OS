import { createHash, createHmac } from "node:crypto";
import type { DeveloperWebhookTransport } from "../src/developer-api/webhook-runtime.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { readFileSync, rmSync, rmdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { loadServerConfig } from "@cosmora/config";
import type { DeveloperTaskView } from "@cosmora/contracts";
import {
  DeveloperApiStore,
  EmergencyStopStore,
  ManagerWorkStore,
  ManagerWorkConflict,
  PolicyStore,
  ProjectStore,
  openDatabase,
  runMigrations
} from "@cosmora/db";
import { buildApp } from "../src/app.js";
import { StaticIdentityResolver } from "../src/identity.js";
import { createDeveloperIdentityResolver } from "../src/developer-api/developer-key-resolver.js";
import { buildModelRuntime, loadModelRegistryDocument } from "../src/model-runtime.js";
import {
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  type ModelProviderAdapter
} from "@cosmora/model-gateway";
import { ManagerWorkCoordinator } from "../src/manager-work-coordinator.js";
import { AccountStore } from "../src/account-settings/account-store.js";
import { DeveloperTaskRuntime } from "../src/developer-api/task-runtime.js";

type Task = DeveloperTaskView & { work_id: string };

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});
async function fixture(
  level: "A0" | "A2" = "A2",
  afterText?: (stage: string) => Promise<void>,
  notify?: DeveloperWebhookTransport
) {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite),
    works = new ManagerWorkStore(db.sqlite),
    keys = new DeveloperApiStore(db.sqlite),
    policy = new PolicyStore(db.sqlite);
  const project = projects.createEmptyProject("api-task-project", "API task", "owner-a", "ACTIVE");
  policy.ensureProfile("api-task-project");
  policy.updateProfile({
    projectId: "api-task-project",
    baseLevel: level,
    expectedVersion: 1,
    overrides: []
  });
  const config = loadServerConfig({ NODE_ENV: "test" }),
    runtime = await buildModelRuntime(config),
    budget = new AccountStore(db.sqlite);
  budget.migrate();
  const calls: string[] = [];
  const adapter: ModelProviderAdapter = {
    id: "mock",
    modelId: "manager-b0.1",
    async *stream(r) {
      calls.push(r.task_type);
      const value =
        r.task_type === "manager_work_plan"
          ? {
              summary: "Compute totals",
              instructions: "Create result.md with totals",
              complexity: "simple",
              needs_critic: true,
              requires_external_actions: false
            }
          : r.task_type === "manager_work_draft"
            ? { files: [{ name: "result.md", content: "Q1=200\nQ2=200\nTOTAL=400" }] }
            : { verdict: "PASS", reason: "Exact totals" };
      yield { type: "text.delta", delta: JSON.stringify(value) };
      await afterText?.(r.task_type);
      await Promise.resolve();
      yield {
        type: "response.completed",
        provider: "mock",
        model: "manager-b0.1",
        finishReason: "stop",
        usage: { inputTokens: 100, outputTokens: 100 }
      };
    }
  };
  runtime.gateway = new ModelGateway(
    [adapter],
    new ModelRouter(new ModelRegistry(loadModelRegistryDocument("config/model-registry.v1.json")))
  );
  const coordinator = new ManagerWorkCoordinator({
    store: works,
    projects,
    policy,
    emergency: new EmergencyStopStore(db.sqlite),
    gateway: runtime.gateway,
    manager: runtime.manager,
    ownerBudget: budget
  });
  const key = keys.issue(
    "owner-a",
    ["tasks.read", "tasks.write", "files.read", "webhooks.write"],
    600000
  );
  const app = buildApp({
    config,
    database: db,
    projectStore: projects,
    policyStore: policy,
    managerWorkStore: works,
    managerWorkCoordinator: coordinator,
    developerApiStore: keys,
    ...(notify ? { developerWebhookTransport: notify } : {}),
    modelGateway: runtime.gateway,
    chat: runtime.chat,
    identityResolver: createDeveloperIdentityResolver(
      keys,
      new StaticIdentityResolver({
        owner_id: "owner-a",
        actor_id: "owner-actor",
        actor_kind: "owner",
        session_id: "session-a",
        assurance: "local",
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        authenticated_at: new Date().toISOString()
      })
    )
  });
  await app.ready();
  cleanups.push(async () => {
    await coordinator.stop();
    await app.close();
    db.close();
  });
  const headers = (token = key.token) => ({ authorization: "Bearer " + token });
  const create = () =>
    app.inject({
      method: "POST",
      url: "/api/v1/developer/v1/tasks",
      headers: headers(),
      payload: {
        project_id: "api-task-project",
        goal: "Compute Q1, Q2 and total as a file",
        client_request_id: "same-client-id"
      }
    });
  void project;
  return {
    db,
    projects,
    works,
    keys,
    policy,
    runtime,
    coordinator,
    key,
    app,
    headers,
    create,
    calls
  };
}

describe("developer tasks use actual Work execution", { timeout: 20000 }, () => {
  it("admits once, executes the real coordinator and downloads only the verified result", async () => {
    const f = await fixture();
    const first = await f.create();
    expect(first.statusCode, first.body).toBe(201);
    const task = first.json<{ task_id: string; work_id: string }>();
    expect(task.work_id).toBeTruthy();
    expect((await f.create()).json<Task>().work_id).toBe(task.work_id);
    await f.coordinator.execute(task.work_id, "owner-a");
    const path = "/api/v1/developer/v1/tasks/" + task.task_id;
    const result = await f.app.inject({ method: "GET", url: path, headers: f.headers() });
    expect(result.json<Task>(), result.body + JSON.stringify(f.calls)).toMatchObject({
      status: "completed",
      execution_status: "completed",
      result_file: "result.md",
      files: [{ name: "result.md", bytes: 23 }]
    });
    const download = await f.app.inject({
      method: "GET",
      url: path + "/files/result.md",
      headers: f.headers()
    });
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe("Q1=200\nQ2=200\nTOTAL=400");
    expect(download.headers["content-type"]).toContain("application/octet-stream");
    expect((await f.create()).json<Task>().status).toBe("completed");
    expect(f.calls).toHaveLength(3);
    const usagePath = path + "/usage";
    const usage = await f.app.inject({ method: "GET", url: usagePath, headers: f.headers() });
    expect(usage.statusCode, usage.body).toBe(200);
    const receipts = usage.json<{ source: string; usage: Array<Record<string, unknown>> }>().usage;
    expect(usage.json<{ source: string; usage: Array<Record<string, unknown>> }>().source).toBe(
      "model_usage_ledger"
    );
    expect(receipts).toHaveLength(3);
    expect(
      receipts.every(
        (r) => r.status === "committed" && r.input_tokens === 100 && r.output_tokens === 100
      )
    ).toBe(true);
    await f.app.inject({ method: "GET", url: usagePath, headers: f.headers() });
    expect(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM model_usage_ledger").get()?.n).toBe(3);
    const other = f.keys.issue("owner-a", ["tasks.read", "tasks.write", "files.read"], 600000);
    expect(
      (await f.app.inject({ method: "GET", url: usagePath, headers: f.headers(other.token) }))
        .statusCode
    ).toBe(404);
    expect(
      (await f.app.inject({ method: "GET", url: path, headers: f.headers(other.token) })).statusCode
    ).toBe(404);
    expect(
      (
        await f.app.inject({
          method: "GET",
          url: path + "/files/result.md",
          headers: f.headers(other.token)
        })
      ).statusCode
    ).toBe(404);
    const noFiles = f.keys.issue("owner-a", ["tasks.read"], 600000);
    expect(
      (
        await f.app.inject({
          method: "GET",
          url: path + "/files/result.md",
          headers: f.headers(noFiles.token)
        })
      ).statusCode
    ).toBe(403);
  });

  it("streams terminal Work, verifies an outgoing signature and recovers a lost acknowledgement", async () => {
    const deliveries: { id: string; body: string; attempt: string }[] = [];
    const processed = new Set<string>();
    let secret = "";
    const send: DeveloperWebhookTransport = (url, input, active) => {
      active();
      expect(url.href).toBe("https://client.example/hooks");
      const headers = new Headers(input.headers);
      expect(headers.has("authorization")).toBe(false);
      const body = input.body;
      if (typeof body !== "string") throw Error("Expected the raw JSON body");
      const id = headers.get("x-kosmora-delivery-id")!;
      const timestamp = headers.get("x-kosmora-timestamp");
      expect(Math.abs(Date.now() - Number(timestamp) * 1000)).toBeLessThan(5000);
      const verified = createHmac("sha256", createHash("sha256").update(secret).digest())
        .update(timestamp + ".")
        .update(body)
        .digest("hex");
      expect(headers.get("x-kosmora-signature")).toBe(verified);
      expect(JSON.parse(body)).toMatchObject({
        delivery_id: id,
        event: "task.completed",
        status: "completed"
      });
      deliveries.push({ id, body, attempt: headers.get("x-kosmora-delivery-attempt")! });
      if (!processed.has(id)) {
        processed.add(id);
        return Promise.reject(Error("Callback processed the event, but its response was lost"));
      }
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const f = await fixture("A2", undefined, send);
    const endpoint = "/api/v1/developer/v1/webhooks";
    const sub = (
      await f.app.inject({
        method: "POST",
        url: endpoint,
        headers: f.headers(),
        payload: { url: "https://client.example/hooks", events: ["task.completed"] }
      })
    ).json<{ secret: string; subscription: { webhook_id: string } }>();
    secret = sub.secret;
    const second = f.keys.issue("owner-a", ["webhooks.write", "tasks.read"], 600000);
    const other = await f.app.inject({
      method: "POST",
      url: endpoint,
      headers: f.headers(second.token),
      payload: { url: "https://other.example/hooks", events: ["task.completed"] }
    });
    expect(other.statusCode).toBe(201);
    const foreign = f.keys.issue("owner-b", ["tasks.write", "tasks.read"], 600000);
    const denied = await f.app.inject({
      method: "POST",
      url: "/api/v1/developer/v1/tasks",
      headers: f.headers(foreign.token),
      payload: {
        project_id: "api-task-project",
        goal: "Compute totals",
        client_request_id: "another"
      }
    });
    expect(denied.statusCode).toBe(404);

    const task = (await f.create()).json<Task>();
    const path = "/api/v1/developer/v1/tasks/" + task.task_id;
    const stream = f.app.inject({ method: "GET", url: path + "/events", headers: f.headers() });
    await f.coordinator.execute(task.work_id, "owner-a");
    const sse = await stream;
    expect(sse.headers["content-type"]).toContain("text/event-stream");
    const statuses = sse.body
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice(6)) as Task);
    expect(statuses.at(-1)).toMatchObject({ status: "completed", files: [{ name: "result.md" }] });
    const journalUrl = endpoint + "/" + sub.subscription.webhook_id + "/deliveries";
    const viewJournal = () =>
      f.app.inject({ method: "GET", url: journalUrl, headers: f.headers() });
    await expect
      .poll(
        async () =>
          (await viewJournal()).json<{
            deliveries: { status: string }[];
          }>().deliveries[0]?.status,
        { timeout: 5000 }
      )
      .toBe("delivered");
    expect(deliveries.map(({ id }) => id)).toEqual([deliveries[0]!.id, deliveries[0]!.id]);
    expect(deliveries.map(({ body }) => body)).toEqual([deliveries[0]!.body, deliveries[0]!.body]);
    expect(deliveries.map(({ attempt }) => attempt)).toEqual(["1", "2"]);
    expect(processed.size).toBe(1);
    expect((await viewJournal()).json()).toMatchObject({
      deliveries: [
        {
          delivery_id: deliveries[0]!.id,
          task_id: task.task_id,
          status: "delivered",
          attempt: 2,
          last_http_status: 204
        }
      ]
    });
    expect(
      (await f.app.inject({ method: "GET", url: journalUrl, headers: f.headers(second.token) }))
        .statusCode
    ).toBe(404);
    expect(
      (
        await f.app.inject({
          method: "GET",
          url: path + "/events",
          headers: f.headers(second.token)
        })
      ).statusCode
    ).toBe(404);
    const report = await f.app.inject({
      method: "GET",
      url: path + "/files/result.md",
      headers: f.headers()
    });
    expect(report.statusCode).toBe(200);
    expect(createHash("sha256").update(report.rawPayload).digest("hex")).toBe(
      statuses.at(-1)?.files?.[0]?.sha256
    );
    expect((await f.create()).json<Task>().task_id).toBe(task.task_id);
    expect((await viewJournal()).json()).toMatchObject({
      deliveries: [{ delivery_id: deliveries[0]!.id }]
    });
    f.keys.revoke("owner-a", f.key.key_id);
    expect(
      (await f.app.inject({ method: "GET", url: path + "/events", headers: f.headers() }))
        .statusCode
    ).toBe(401);
  });

  it("preserves default approval and write permissions rather than silently escalating them", async () => {
    const f = await fixture("A0");
    const task = (await f.create()).json<Task>();
    await f.coordinator.execute(task.work_id, "owner-a");
    const result = await f.app.inject({
      method: "GET",
      url: "/api/v1/developer/v1/tasks/" + task.task_id,
      headers: f.headers()
    });
    expect(result.json<Task>(), result.body + JSON.stringify(f.calls)).toMatchObject({
      status: "running",
      execution_status: "awaiting_approval"
    });
    expect(f.policy.getProfile("api-task-project")?.base_level).toBe("A0");
    expect(
      (
        await f.app.inject({
          method: "POST",
          url: `/api/v1/projects/api-task-project/work/${task.work_id}/control`,
          headers: f.headers(),
          payload: { version: 2, action: "approve" }
        })
      ).statusCode
    ).toBe(401);
    expect(
      (
        await f.app.inject({
          method: "GET",
          url: `/api/v1/developer/v1/tasks/${task.task_id}/files/result.md`,
          headers: f.headers()
        })
      ).statusCode
    ).toBe(404);
  });

  it("recovers a lost dispatch binding through stable Work idempotency and cancels on revoke", async () => {
    const f = await fixture();
    const task = (await f.create()).json<Task>();
    f.db.sqlite
      .prepare("UPDATE developer_task_work_bindings SET work_id=NULL WHERE task_id=?")
      .run(task.task_id);
    const recovered = new DeveloperTaskRuntime({
      tasks: f.keys,
      works: f.works,
      projects: f.projects,
      coordinator: f.coordinator,
      // Server configuration may change between admission and crash recovery.
      inputTokens: 80000,
      outputTokens: 5000
    });
    recovered.reconcile();
    expect(f.keys.taskBinding("owner-a", f.key.key_id, task.task_id)?.work_id).toBe(task.work_id);
    expect(f.works.list("api-task-project", "owner-a")).toHaveLength(1);
    f.keys.revoke("owner-a", f.key.key_id);
    vi.spyOn(f.coordinator, "control").mockImplementationOnce(() => {
      throw new ManagerWorkConflict("STALE_EXECUTION");
    });
    recovered.reconcile();
    expect(f.keys.getTask("owner-a", task.task_id).status).toBe("queued");
    expect(f.keys.taskBinding("owner-a", f.key.key_id, task.task_id)?.last_error).toBe(
      "TASK_SYNC_RETRY"
    );
    recovered.reconcile();
    expect(f.keys.getTask("owner-a", task.task_id).status).toBe("cancelled");
    expect(f.works.get(task.work_id, "owner-a")?.status).toBe("cancelled");
    expect(f.keys.taskBinding("owner-a", f.key.key_id, task.task_id)?.last_error).toBeNull();
    expect(f.calls).toHaveLength(0);
  });

  it("rejects unsupported inputs/foreign projects before leaving a queued task and fences key namespaces", async () => {
    const f = await fixture();
    f.projects.createEmptyProject("foreign-project", "Foreign", "owner-b", "ACTIVE");
    for (const payload of [
      { goal: "Test", client_request_id: "x" },
      { project_id: "missing", goal: "Test", client_request_id: "x" },
      { project_id: "foreign-project", goal: "Test", client_request_id: "x" },
      {
        project_id: "api-task-project",
        goal: "Test",
        client_request_id: "x",
        files: ["not-an-authorized-file"]
      }
    ]) {
      const response = await f.app.inject({
        method: "POST",
        url: "/api/v1/developer/v1/tasks",
        headers: f.headers(),
        payload
      });
      expect([400, 404]).toContain(response.statusCode);
    }
    expect(f.keys.listTasks("owner-a")).toHaveLength(0);
    const a = (await f.create()).json<Task>();
    const other = f.keys.issue("owner-a", ["tasks.write", "tasks.read"], 600000);
    const b = await f.app.inject({
      method: "POST",
      url: "/api/v1/developer/v1/tasks",
      headers: f.headers(other.token),
      payload: {
        project_id: "api-task-project",
        goal: "Compute Q1, Q2 and total as a file",
        client_request_id: "same-client-id"
      }
    });
    expect(b.statusCode, b.body).toBe(201);
    expect(b.json<Task>().task_id).not.toBe(a.task_id);
    expect(
      (
        await f.app.inject({
          method: "GET",
          url: "/api/v1/developer/v1/tasks",
          headers: f.headers(other.token)
        })
      ).json<{ tasks: Task[] }>().tasks
    ).toHaveLength(1);
    await f.app.inject({
      method: "POST",
      url: `/api/v1/developer/v1/tasks/${a.task_id}/cancel`,
      headers: f.headers()
    });
    expect(f.works.get(a.work_id, "owner-a")?.status).toBe("cancelled");
    expect((await f.create()).json<Task>().status).toBe("cancelled");
  });

  it("keeps queue saturation visible and admits the same task once capacity returns", async () => {
    const f = await fixture();
    const blocked = vi.spyOn(f.works, "create").mockImplementation(() => {
      throw new ManagerWorkConflict("WORK_QUEUE_LIMIT");
    });
    const task = (await f.create()).json<Task>();
    expect(task).toMatchObject({ status: "queued", error_code: "WORK_QUEUE_LIMIT" });
    expect(task.work_id).toBeUndefined();
    blocked.mockRestore();
    const next = await f.app.inject({
      method: "GET",
      url: "/api/v1/developer/v1/tasks/" + task.task_id,
      headers: f.headers()
    });
    expect(next.json<Task>()).toMatchObject({ status: "queued", error_code: null });
    expect(next.json<Task>().work_id).toBeTruthy();
    expect(f.works.list("api-task-project", "owner-a")).toHaveLength(1);
  });

  it("does not publish a draft that arrives after cancellation", async () => {
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const f = await fixture("A2", async (stage) => {
      if (stage === "manager_work_draft") {
        entered();
        await wait;
      }
    });
    const task = (await f.create()).json<Task>();
    const execution = f.coordinator.execute(task.work_id, "owner-a");
    await started;
    try {
      const cancelled = await f.app.inject({
        method: "POST",
        url: `/api/v1/developer/v1/tasks/${task.task_id}/cancel`,
        headers: f.headers()
      });
      expect(cancelled.json<Task>().status).toBe("cancelled");
    } finally {
      release();
    }
    await execution;
    expect(f.works.get(task.work_id, "owner-a")?.status).toBe("cancelled");
    expect(f.works.file(task.work_id, "owner-a", "result.md")).toBeNull();
    expect(f.calls).toEqual(["manager_work_plan", "manager_work_draft"]);
    const receipts = f.keys.taskUsage("owner-a", f.key.key_id, task.task_id);
    expect(receipts).toHaveLength(2);
    expect(receipts.some((r) => r.input_tokens === null && r.output_tokens === null)).toBe(true);
  });

  it("refuses a download when the persisted result no longer matches its published version", async () => {
    const f = await fixture();
    const task = (await f.create()).json<Task>();
    await f.coordinator.execute(task.work_id, "owner-a");
    f.db.sqlite
      .prepare("UPDATE manager_work_files SET content='corrupt' WHERE execution_id=?")
      .run(task.work_id);
    const response = await f.app.inject({
      method: "GET",
      url: `/api/v1/developer/v1/tasks/${task.task_id}/files/result.md`,
      headers: f.headers()
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("Q1=");
    expect(response.body).not.toContain("corrupt");
  });

  it("runs the external Node client over HTTP through execution, verified download, outbound webhook and revoke", async () => {
    let receiverPort = "";
    const attempts: Array<{ id: string | null; body: string; receipt: number }> = [];
    let invalidSignatureStatus: number | undefined;
    const transport: DeveloperWebhookTransport = async (target, input, active) => {
      active();
      if (target.href !== "https://receiver.example/kosmora-webhook" || !receiverPort)
        throw Error("Unexpected callback fixture endpoint");
      const url = `http://127.0.0.1:${receiverPort}/kosmora-webhook`;
      const headers = new Headers(input.headers);
      if (typeof input.body !== "string") throw Error("Expected original JSON bytes");
      if (!attempts.length) {
        const tampered = await fetch(url, { ...input, body: input.body + " " });
        invalidSignatureStatus = tampered.status;
        await tampered.body?.cancel();
      }
      const accepted = await fetch(url, input);
      attempts.push({
        id: headers.get("x-kosmora-delivery-id"),
        body: input.body,
        receipt: accepted.status
      });
      if (attempts.length === 1) {
        await accepted.body?.cancel();
        throw Error("First HTTP acknowledgement lost after recipient handled the event");
      }
      return accepted;
    };
    const f = await fixture("A2", undefined, transport);
    f.coordinator.start();
    const origin = await f.app.listen({ host: "127.0.0.1", port: 0 });
    const example = promisify(execFile)(
      process.execPath,
      [fileURLToPath(new URL("../../../examples/developer-client.mjs", import.meta.url)), origin],
      {
        env: {
          ...process.env,
          KOSMORA_PROJECT_ID: "api-task-project",
          KOSMORA_OWNER_COOKIE: "fixture=1",
          KOSMORA_WEBHOOK_URL: "https://receiver.example/kosmora-webhook",
          KOSMORA_WEBHOOK_LOCAL_PORT: "0"
        },
        timeout: 15000
      }
    );
    createInterface({ input: example.child.stdout! }).on("line", (line) => {
      const match = /^webhook receiver listening: (\d+)$/.exec(line);
      if (match) receiverPort = match[1]!;
    });
    const { stdout } = await example;
    expect(stdout).toContain("canonical task receipts: 3");
    expect(stdout).toMatch(/verified outbound webhook: dld_[a-f0-9]{24} attempts: 2/);
    expect(invalidSignatureStatus).toBe(401);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.id).toMatch(/^dld_/);
    expect(attempts[0]?.receipt).toBe(204);
    expect(attempts[1]).toEqual(attempts[0]);
    expect(stdout).toContain("revoked key rejected: ok");
    const file = /^verified result: (.+) [a-f0-9]{64}$/m.exec(stdout)?.[1]?.trim();
    expect(file).toBeTruthy();
    // The example intentionally writes to a fresh temporary output folder.
    if (file && resolve(dirname(file)).startsWith(resolve(tmpdir(), "kosmora-api-result-"))) {
      try {
        expect(readFileSync(file, "utf8")).toBe("Q1=200\nQ2=200\nTOTAL=400");
      } finally {
        rmSync(file);
        rmdirSync(dirname(file));
      }
    } else throw new Error("UNEXPECTED_EXAMPLE_OUTPUT_PATH");
    const issued = f.keys.list("owner-a").find((k) => k.key_id !== f.key.key_id);
    expect(issued?.revoked_at).toBeTruthy();
  });
});
