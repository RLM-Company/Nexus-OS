import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import {
  AutomationStore,
  EmergencyStopStore,
  ManagerWorkStore,
  openDatabase,
  PolicyStore,
  ProjectStore,
  runMigrations,
  WorkflowStore
} from "@cosmora/db";
import { buildApp } from "../src/app.js";
import { LOCAL_DEVELOPMENT_IDENTITY as identity } from "../src/identity.js";
import {
  configuredOAuthProviders,
  serviceWriteScope
} from "../src/integrations/oauth-providers.js";
import { ServiceAccounts } from "../src/integrations/oauth-runtime.js";
import { serviceAccountsPrivacy } from "../src/integrations/oauth-privacy.js";
import { OwnerPrivacyCoordinator } from "../src/account-settings/privacy/coordinator.js";
import { ServiceAccountStore, ServiceGrantCipher } from "../src/integrations/oauth-store.js";

const origin = "https://kosmora.example";
const providers = configuredOAuthProviders(origin, {
  KOSMORA_INTEGRATION_GOOGLE_CLIENT_ID: "fixture-client",
  KOSMORA_INTEGRATION_GOOGLE_CLIENT_SECRET: "fixture-secret"
});
type WriteReceipt = {
  operation_id: string;
  argument_version: number;
  status: string;
  automation_inbox_id: string | null;
};

const owner = identity.owner_id;
const gmailRead = "https://www.googleapis.com/auth/gmail.readonly";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanups.splice(0)) await dispose();
});

async function fixture(service: "gmail" | "google-calendar" = "gmail", path = ":memory:") {
  const db = openDatabase(path);
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite);
  const policy = new PolicyStore(db.sqlite);
  const stop = new EmergencyStopStore(db.sqlite);
  const project = projects.createProject("Write fixture", randomUUID(), owner).project.id;
  const other = projects.createProject("Other project", randomUUID(), owner).project.id;
  const foreign = projects.createProject("Foreign project", randomUUID(), "foreign-owner").project
    .id;
  const store = new ServiceAccountStore(
    db.sqlite,
    new ServiceGrantCipher(new Uint8Array(32).fill(9))
  );
  const scope = { ownerId: owner, projectId: project, service };
  const writeScope = serviceWriteScope(service)!;
  let value = false,
    revision = 1,
    mode: "ok" | "lost" | "denied" = "ok";
  let tokenScope = writeScope,
    tokenLifetime = 3600;
  let writes = 0,
    reads = 0,
    refreshes = 0,
    token = "synthetic-token";
  let readbackUnavailable = false;
  let otherLabel = false;
  let authorized = true;
  const request = vi.fn<typeof fetch>(async (url, init) => {
    await Promise.resolve();
    expect(init?.redirect).toBe("error");
    if (url === providers[0]!.token) {
      if ((init?.body as URLSearchParams).get("grant_type") === "refresh_token") {
        refreshes++;
        token = "synthetic-refreshed";
      }
      return Response.json({
        access_token: token,
        refresh_token: "synthetic-refresh",
        token_type: "Bearer",
        expires_in: tokenLifetime,
        scope: tokenScope
      });
    }
    if (!(url instanceof URL)) throw Error("Expected fixed provider URL");
    const target = url;
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer " + token);
    expect(target.hostname).toBe(
      service === "gmail" ? "gmail.googleapis.com" : "www.googleapis.com"
    );
    if (init?.method === "POST" || init?.method === "PATCH") {
      writes++;
      if (typeof init.body !== "string") throw Error("Expected a JSON body");
      const payload: unknown = JSON.parse(init.body);
      if (mode === "denied") return Response.json({}, { status: 403 });
      if (service === "gmail") {
        expect(target.pathname).toBe("/gmail/v1/users/me/messages/item_123/modify");
        expect(payload).toEqual(
          value ? { removeLabelIds: ["STARRED"] } : { addLabelIds: ["STARRED"] }
        );
      } else {
        expect(target.pathname).toBe("/calendar/v3/calendars/primary/events/item_123");
        expect(target.searchParams.get("sendUpdates")).toBe("none");
        expect(new Headers(init.headers).get("if-match")).toBe(`"v${revision}"`);
        expect(payload).toEqual({
          transparency: value ? "transparent" : "opaque"
        });
      }
      value = !value;
      revision++;
      if (mode === "lost") throw Error("synthetic transport failed after effect");
      return Response.json({ id: "item_123" });
    }
    reads++;
    if (!authorized) return Response.json({}, { status: 401 });
    if (readbackUnavailable && writes) return Response.json({}, { status: 503 });
    return Response.json(
      service === "gmail"
        ? {
            id: "item_123",
            labelIds: [...(value ? ["STARRED"] : []), ...(otherLabel ? ["INBOX"] : [])]
          }
        : {
            id: "item_123",
            etag: `"v${revision}"`,
            transparency: value ? "opaque" : "transparent",
            eventType: "default",
            status: "confirmed",
            organizer: { self: true }
          }
    );
  });
  let accounts: ServiceAccounts;
  let dropNextConfirm: "before" | "after" | undefined;
  const createApp = () => {
    accounts = new ServiceAccounts(store, providers, origin, request);
    const instance = buildApp({
      config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin }),
      database: db,
      projectStore: projects,
      policyStore: policy,
      emergencyStopStore: stop,
      serviceAccounts: accounts
    });
    instance.addHook("onRequest", (request, reply, done) => {
      if (dropNextConfirm === "before" && request.url.endsWith("/confirm")) {
        dropNextConfirm = undefined;
        reply.hijack();
        reply.raw.destroy();
        return;
      }
      done();
    });
    instance.addHook("onSend", (request, reply, payload, done) => {
      if (dropNextConfirm === "after" && request.url.endsWith("/confirm")) {
        dropNextConfirm = undefined;
        reply.hijack();
        reply.raw.destroy();
        return;
      }
      done(null, payload);
    });
    return instance;
  };
  let app = createApp();
  cleanups.push(async () => {
    await app.close();
    db.close();
  });
  const root = (id: string) => `/api/v1/projects/${id}/integrations/accounts`;
  const writesPath = (id: string) => `${root(id)}/${service}/writes`;
  const post = (url: string, payload: Record<string, unknown> = {}) =>
    app.inject({ method: "POST", url, headers: { origin }, payload });
  async function connect(access: "read" | "write" = "write", id = project) {
    const start = await post(`${root(id)}/${service}/connect`, { access });
    expect(start.statusCode).toBe(200);
    const proof = start.json<{ state: string; proof: string; authorization_url: string }>();
    expect(new URL(proof.authorization_url).searchParams.get("scope")).toBe(
      access === "write" ? writeScope : gmailRead
    );
    return post(root(id) + "/finish", { state: proof.state, proof: proof.proof, code: "fixture" });
  }
  return {
    db,
    scope,
    project,
    other,
    foreign,
    store,
    privacy: () => serviceAccountsPrivacy(accounts),
    connect,
    post,
    root,
    writesPath,
    counts: () => ({ writes, reads, refreshes }),
    recordProviderValue(confirmed: boolean) {
      value = confirmed;
    },
    changeProviderRevision() {
      otherLabel = !otherLabel;
      revision++;
    },
    revokeAtProvider() {
      authorized = false;
    },
    setReadbackUnavailable(value: boolean) {
      readbackUnavailable = value;
    },
    setMode(next: typeof mode) {
      mode = next;
    },
    setGrant(next: string, seconds = 3600) {
      tokenScope = next;
      tokenLifetime = seconds;
    },
    async restart() {
      await app.close();
      app = createApp();
    },
    journal: (id = project, workId?: string) =>
      app.inject({ url: writesPath(id) + (workId ? "?work_id=" + workId : "") }),
    async preview(
      value = true,
      requestId = randomUUID(),
      binding?: { id: string; version: number },
      result?: { id: string; version: number }
    ) {
      return post(writesPath(project) + "/preview", {
        request_id: requestId,
        arguments: {
          target_id: "item_123",
          value,
          ...(binding ? { workflow: binding } : {}),
          ...(result ? { work_result: result } : {})
        }
      });
    },
    async loseClientConfirmation(receipt: WriteReceipt, boundary: "before" | "after" = "after") {
      const address = await app.listen({ host: "127.0.0.1", port: 0 });
      dropNextConfirm = boundary;
      return fetch(`${address}${writesPath(project)}/${receipt.operation_id}/confirm`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ argument_version: receipt.argument_version }),
        signal: AbortSignal.timeout(5_000)
      });
    },
    action(receipt: WriteReceipt, action = "confirm", id = project) {
      return post(`${writesPath(id)}/${receipt.operation_id}/${action}`, {
        argument_version: receipt.argument_version
      });
    }
  };
}

function createReceiptWorkflow(db: ReturnType<typeof openDatabase>, project: string) {
  return new WorkflowStore(db.sqlite).create(project, owner, {
    name: "Synthetic receipt",
    description: "Test",
    parameters: [],
    nodes: [{ id: "result", title: "Result", goal: "Record the receipt", depends_on: [] }],
    requirements: ["work.files.create"],
    expected_results: ["result.md"]
  });
}

function mockedWork(db: ReturnType<typeof openDatabase>, project: string) {
  const store = new ManagerWorkStore(db.sqlite);
  const started = store.create(project, owner, owner, {
    client_request_id: randomUUID(),
    goal: "Summarize synthetic result",
    worker_role: "analyst"
  });
  const draft = { files: [{ name: "result.md", content: "Test result" }] };
  const ready = store.save({ ...started!, status: "running", stage: "publish", draft });
  store.publish(ready.id, owner, draft);
  const result = store.save({ ...ready, status: "completed", stage: "done" });
  return { store, result, binding: { id: result.id, version: result.version } };
}

it.each(["gmail", "google-calendar"] as const)(
  "rejects a stale or cross-project Work result before dispatching %s",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const foreign = mockedWork(f.db, f.other);
    const denied = await f.preview(true, randomUUID(), undefined, foreign.binding);
    expect(denied.statusCode).toBe(404);
    expect(f.counts()).toMatchObject({ writes: 0, reads: 0 });
    const { store, result, binding } = mockedWork(f.db, f.project);
    const requestId = randomUUID();
    const preview = (await f.preview(true, requestId, undefined, binding)).json<WriteReceipt>();
    const next = store.acceptResult(result.id, owner, owner, result.version);
    const obsolete = await f.action(preview);
    expect(obsolete.statusCode, obsolete.body).toBe(409);
    expect(obsolete.json()).toEqual({ error: { code: "SERVICE_WORK_RESULT_CHANGED" } });
    expect(f.counts()).toMatchObject({ writes: 0, reads: 1 });
    const current = (
      await f.preview(true, requestId, undefined, { id: next.id, version: next.version })
    ).json<WriteReceipt>();
    expect(current).toMatchObject({
      operation_id: preview.operation_id,
      argument_version: preview.argument_version + 1
    });
    expect((await f.action(preview)).statusCode).toBe(409);
    expect(f.counts().writes).toBe(0);
    const confirmed = (await f.action(current)).json<{
      readback?: { value: boolean; observed_at: string; revision: string };
    }>();
    expect(confirmed).toMatchObject({
      status: "completed",
      arguments: { work_result: { id: next.id, version: next.version } },
      readback: { value: true }
    });
    expect(Number.isFinite(Date.parse(confirmed.readback?.observed_at ?? ""))).toBe(true);
    expect(confirmed.readback?.revision.length).toBeGreaterThan(0);
    expect((await f.journal(f.project, result.id)).json()).toMatchObject({
      operations: [
        {
          operation_id: preview.operation_id,
          status: "completed"
        }
      ]
    });
    expect((await f.journal(f.project, foreign.result.id)).json()).toEqual({ operations: [] });
    expect(f.counts().writes).toBe(1);
  }
);

it.each(["gmail", "google-calendar"] as const)(
  "executes the reviewed %s change once and keeps one inbox receipt after reload",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const workflow = createReceiptWorkflow(f.db, f.project);
    const preview = (
      await f.preview(true, randomUUID(), { id: workflow.id, version: workflow.version })
    ).json<WriteReceipt>();
    expect(preview).toMatchObject({
      status: "preview",
      previous_value: false,
      argument_version: 1
    });
    expect(f.counts().writes).toBe(0);
    await Promise.all([f.action(preview), f.action(preview)]);
    const completed = (await f.action(preview)).json<WriteReceipt>();
    expect(completed.status).toBe("completed");
    expect(typeof completed.automation_inbox_id).toBe("string");
    expect(f.counts().writes).toBe(1);
    await f.restart();
    expect((await f.journal()).json()).toEqual({ operations: [completed] });
    expect((await f.action(preview)).json()).toEqual(completed);
    expect(f.counts().writes).toBe(1);
    expect(new AutomationStore(f.db.sqlite).listEventReceipts(owner, f.project)).toMatchObject([
      {
        id: completed.automation_inbox_id,
        receipt_id: preview.operation_id,
        event_id: preview.operation_id
      }
    ]);
    const reverse = (await f.preview(false)).json<WriteReceipt>();
    expect(reverse).toMatchObject({ status: "preview", previous_value: true });
    expect((await f.action(reverse)).json()).toMatchObject({ status: "completed" });
    expect(f.counts().writes).toBe(2);
  }
);

it.each(["gmail", "google-calendar"] as const)(
  "persists a %s preview conflict and requires a newly reviewed revision",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const requestId = randomUUID();
    const reviewed = (await f.preview(true, requestId)).json<WriteReceipt>();
    f.changeProviderRevision();
    const conflict = await f.action(reviewed);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: { code: "SERVICE_PREVIEW_STALE" } });
    expect(f.counts()).toMatchObject({ writes: 0, reads: 2 });
    await f.restart();
    expect((await f.journal()).json()).toMatchObject({
      operations: [
        { operation_id: reviewed.operation_id, status: "preview", reason: "SERVICE_PREVIEW_STALE" }
      ]
    });
    expect((await f.action(reviewed)).statusCode).toBe(409);
    expect(f.counts()).toMatchObject({ writes: 0, reads: 2 });
    const refreshed = (await f.preview(true, requestId)).json<WriteReceipt>();
    expect(refreshed).toMatchObject({
      operation_id: reviewed.operation_id,
      argument_version: reviewed.argument_version + 1,
      reason: null
    });
    expect((await f.action(reviewed)).statusCode).toBe(409);
    const result = await f.action(refreshed);
    expect(result.json()).toMatchObject({ status: "completed", readback: { value: true } });
    expect((await f.action(refreshed)).json()).toEqual(result.json());
    expect(f.counts()).toMatchObject({ writes: 1, reads: 5 });
  }
);

it("rejects prior argument versions, protects project/owner, and persists cancellation", async () => {
  const f = await fixture();
  await f.connect();
  const requestId = randomUUID();
  const old = (await f.preview(false, requestId)).json<WriteReceipt>();
  const updated = (await f.preview(true, requestId)).json<WriteReceipt>();
  expect(updated).toMatchObject({ operation_id: old.operation_id, argument_version: 2 });
  expect((await f.action(old)).json()).toEqual({ error: { code: "SERVICE_PREVIEW_STALE" } });
  expect((await f.action(updated, "confirm", f.other)).statusCode).toBe(404);
  expect((await f.action(updated, "confirm", f.foreign)).statusCode).toBe(404);
  expect((await f.journal(f.other)).json()).toEqual({ operations: [] });
  expect((await f.action(updated, "cancel")).json()).toMatchObject({ status: "cancelled" });
  expect((await f.action(updated)).json()).toMatchObject({ status: "cancelled" });
  expect(f.counts().writes).toBe(0);
});

it.each(["gmail", "google-calendar"] as const)(
  "looks up %s after an ambiguous acknowledgement and never repeats the mutation",
  async (service) => {
    const f = await fixture(service);
    await f.connect();
    const preview = (await f.preview()).json<WriteReceipt>();
    f.setMode("lost");
    expect((await f.action(preview)).json()).toMatchObject({ status: "uncertain" });
    await f.restart();
    expect((await f.action(preview)).json()).toMatchObject({ status: "uncertain" });
    expect((await f.action(preview, "reconcile")).json()).toMatchObject({
      status: "observed",
      reason: "SERVICE_EFFECT_OBSERVED",
      automation_inbox_id: null
    });
    expect((await f.action(preview)).json()).toMatchObject({ status: "observed" });
    expect(f.counts().writes).toBe(1);
  }
);

it.each(["gmail", "google-calendar"] as const)(
  "records an interrupted %s dispatch as uncertain when readback cannot prove a change",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const preview = (await f.preview()).json<WriteReceipt>();
    // Simulate process loss after the durable dispatch claim, before an acknowledgement.
    f.db.sqlite
      .prepare(
        "UPDATE kosmora_service_write_operations SET status='running',updated_at=? WHERE id=?"
      )
      .run(new Date(Date.now() - 61_000).toISOString(), preview.operation_id);
    await f.restart();
    expect((await f.action(preview, "reconcile")).json()).toMatchObject({
      operation_id: preview.operation_id,
      status: "uncertain",
      reason: "SERVICE_WRITE_UNCERTAIN",
      automation_inbox_id: null
    });
    expect((await f.action(preview)).json()).toMatchObject({ status: "uncertain" });
    expect(f.counts().writes).toBe(0);
  }
);

it.each(["gmail", "google-calendar"] as const)(
  "completes %s from the durable acknowledgement and emits a single inbox event",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const workflow = createReceiptWorkflow(f.db, f.project);
    const { binding } = mockedWork(f.db, f.project);
    const preview = (
      await f.preview(true, randomUUID(), { id: workflow.id, version: workflow.version }, binding)
    ).json<WriteReceipt>();
    f.setReadbackUnavailable(true);
    await expect(f.loseClientConfirmation(preview)).rejects.toThrow("fetch failed");
    expect((await f.journal(f.project, binding.id)).json()).toMatchObject({
      operations: [
        {
          operation_id: preview.operation_id,
          status: "uncertain",
          provider_acknowledged: true,
          automation_inbox_id: null
        }
      ]
    });
    const inbox = new AutomationStore(f.db.sqlite);
    expect(inbox.listEventReceipts(owner, f.project)).toEqual([]);
    await f.restart();
    expect((await f.journal(f.project, binding.id)).json()).toMatchObject({
      operations: [{ operation_id: preview.operation_id, status: "uncertain", readback: null }]
    });
    expect((await f.action(preview)).json()).toMatchObject({ status: "uncertain" });
    expect((await f.action(preview, "reconcile")).json()).toMatchObject({
      status: "uncertain",
      readback: null
    });
    expect(f.counts().writes).toBe(1);
    f.setReadbackUnavailable(false);
    const reconciled = await Promise.all([
      f.action(preview, "reconcile"),
      f.action(preview, "reconcile")
    ]);
    const result = reconciled[0].json<WriteReceipt>();
    expect(result).toMatchObject({
      status: "completed",
      provider_acknowledged: true,
      arguments: { work_result: binding },
      readback: { value: true }
    });
    expect(result.automation_inbox_id).toBeTruthy();
    expect(reconciled[1].json()).toEqual(result);
    expect(inbox.listEventReceipts(owner, f.project)).toMatchObject([
      {
        id: result.automation_inbox_id,
        receipt_id: preview.operation_id,
        event_id: preview.operation_id
      }
    ]);
    expect(f.counts().writes).toBe(1);
  }
);

it(
  "recovers a real interrupted dispatch from SQLite without a second provider mutation",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "service-write-interrupt-"));
    const path = join(directory, "journal.sqlite");
    const f = await fixture("gmail", path);
    cleanups.push(() => Promise.resolve(rmSync(directory, { recursive: true, force: true })));
    await f.connect();
    const reviewed = (await f.preview()).json<WriteReceipt>();
    const worker = fork(
      fileURLToPath(new URL("./fixtures/service-write-interrupted.ts", import.meta.url)),
      [path, owner, f.project, reviewed.operation_id, String(reviewed.argument_version)],
      {
        execArgv: ["--import", "tsx", "--conditions=development"],
        stdio: ["ignore", "ignore", "inherit", "ipc"]
      }
    );
    const exit = once(worker, "exit");
    await expect(
      Promise.race([
        // Cold tsx imports on Windows exceed six seconds before dispatch starts.
        // Keep the Linux gate unchanged; this bounds fixture startup, not retries.
        once(worker, "message", {
          signal: AbortSignal.timeout(process.platform === "win32" ? 30_000 : 6000)
        }).then(([message]) => message as unknown),
        exit.then(() => {
          throw Error("Dispatch process exited before the provider recorded the call");
        })
      ]).finally(() => worker.kill("SIGKILL"))
    ).resolves.toEqual({ value: true, writes: 1 });
    expect(await exit).toEqual([null, "SIGKILL"]);
    f.recordProviderValue(true);
    await f.restart();
    expect((await f.journal()).json()).toMatchObject({
      operations: [{ operation_id: reviewed.operation_id, status: "running" }]
    });
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    try {
      expect((await f.action(reviewed, "reconcile")).json()).toMatchObject({
        operation_id: reviewed.operation_id,
        status: "observed",
        provider_acknowledged: false,
        readback: { value: true }
      });
      expect((await f.action(reviewed)).json()).toMatchObject({ status: "observed" });
    } finally {
      clock.mockRestore();
    }
    expect(f.counts()).toMatchObject({ writes: 0, reads: 2 });
  },
  process.platform === "win32" ? 45_000 : 10_000
);

it.each(["before", "after"] as const)(
  "recovers the exact request after the client disconnects %s server confirmation",
  async (boundary) => {
    const f = await fixture();
    await f.connect();
    const reviewed = (await f.preview()).json<WriteReceipt>();
    await expect(f.loseClientConfirmation(reviewed, boundary)).rejects.toThrow("fetch failed");
    expect(f.counts()).toMatchObject({
      writes: boundary === "before" ? 0 : 1,
      reads: boundary === "before" ? 1 : 3
    });
    await f.restart();
    expect((await f.journal()).json()).toMatchObject({
      operations: [
        {
          operation_id: reviewed.operation_id,
          status: boundary === "before" ? "preview" : "completed"
        }
      ]
    });
    expect((await f.action(reviewed)).json()).toMatchObject({
      operation_id: reviewed.operation_id,
      status: "completed",
      readback: { value: true }
    });
    expect(f.counts()).toMatchObject({ writes: 1, reads: 3 });
  }
);

it.each(["gmail", "google-calendar"] as const)(
  "retains an unknown %s effect when access is revoked before readback",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const reviewed = (await f.preview()).json<WriteReceipt>();
    f.setMode("lost");
    expect((await f.action(reviewed)).json()).toMatchObject({ status: "uncertain" });
    await f.post(f.root(f.project) + "/" + service + "/disconnect");
    await f.restart();
    const before = f.counts();
    const lookup = await f.action(reviewed, "reconcile");
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json()).toMatchObject({
      operation_id: reviewed.operation_id,
      status: "uncertain",
      reason: "SERVICE_RECONNECT_REQUIRED",
      readback: null,
      provider_acknowledged: false
    });
    expect(f.counts()).toEqual({ ...before, writes: 1 });
    await f.restart();
    expect((await f.journal()).json()).toEqual({ operations: [lookup.json()] });
    expect((await f.action(reviewed)).json()).toEqual(lookup.json());
    expect(f.counts()).toEqual(before);
  }
);

it("records provider refusal and blocks a pending change after revoke and same-project reconnect", async () => {
  const f = await fixture();
  await f.connect();
  const denied = (await f.preview()).json<WriteReceipt>();
  f.setMode("denied");
  expect((await f.action(denied)).json()).toMatchObject({
    status: "rejected",
    reason: "SERVICE_PROVIDER_REFUSED"
  });
  const revoked = (await f.preview()).json<WriteReceipt>();
  await f.post(f.root(f.project) + "/gmail/disconnect");
  expect((await f.action(revoked)).json()).toEqual({
    error: { code: "SERVICE_RECONNECT_REQUIRED" }
  });
  await f.connect();
  expect((await f.action(revoked)).json()).toMatchObject({
    status: "rejected",
    reason: "SERVICE_RECONNECT_REQUIRED",
    readback: null
  });
  expect(f.counts().writes).toBe(1);
});

it.each(["gmail", "google-calendar"] as const)(
  "refuses the reviewed %s mutation when the provider revokes before confirmation",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const reviewed = (await f.preview()).json<WriteReceipt>();
    f.revokeAtProvider();
    const denied = await f.action(reviewed);
    expect(denied.json()).toEqual({ error: { code: "SERVICE_RECONNECT_REQUIRED" } });
    expect(f.store.row(f.scope)).toMatchObject({
      status: "reauth_required",
      grant_ciphertext: null
    });
    const once = f.counts();
    await f.restart();
    const rejected = (await f.action(reviewed)).json<WriteReceipt>();
    expect(rejected).toMatchObject({
      operation_id: reviewed.operation_id,
      status: "rejected",
      reason: "SERVICE_RECONNECT_REQUIRED",
      readback: null
    });
    expect(f.counts()).toEqual({ ...once, writes: 0 });
    expect((await f.journal()).json()).toEqual({ operations: [rejected] });
  }
);

it("requires the separate write scope and closes access if refresh returns a reduced grant", async () => {
  const f = await fixture();
  f.setGrant(gmailRead);
  expect((await f.connect("read")).statusCode).toBe(200);
  expect((await f.preview()).json()).toEqual({ error: { code: "SERVICE_WRITE_SCOPE_REQUIRED" } });
  f.setGrant(serviceWriteScope("gmail")!, 30);
  expect((await f.connect()).statusCode).toBe(200);
  f.setGrant(gmailRead);
  expect((await f.preview()).json()).toEqual({ error: { code: "SERVICE_RECONNECT_REQUIRED" } });
  expect(f.store.row(f.scope)).toMatchObject({ status: "reauth_required", grant_ciphertext: null });
  expect(f.counts()).toEqual({ writes: 0, reads: 0, refreshes: 1 });
});

it("exports an owner receipt without OAuth credentials and deletes it with the revoked grant", async () => {
  const f = await fixture();
  expect((await f.connect()).statusCode).toBe(200);
  const reviewed = (await f.preview()).json<WriteReceipt>();
  expect((await f.action(reviewed)).json()).toMatchObject({ status: "completed" });
  const privacy = new OwnerPrivacyCoordinator(f.db.sqlite, {
    required: ["account-core", "service-accounts"]
  });
  privacy.register({
    id: "account-core",
    quiesce: (_owner, epoch) => Promise.resolve({ drained: true, fence_epoch: epoch }),
    export: () => Promise.resolve({ complete: true, records: {}, originals: [] }),
    delete: () => Promise.resolve({ deleted_records: 0 })
  });
  privacy.register(f.privacy());
  const exported = await privacy.export(owner);
  expect(JSON.stringify(exported)).toContain(reviewed.operation_id);
  expect(JSON.stringify(exported)).not.toMatch(
    /synthetic-token|synthetic-refresh|grant_ciphertext/
  );
  await f.post(f.root(f.project) + "/gmail/disconnect");
  expect((await f.journal()).json()).toMatchObject({
    operations: [{ operation_id: reviewed.operation_id, status: "completed" }]
  });

  const other = { ownerId: "foreign-owner", projectId: f.foreign, service: "gmail" as const };
  f.store.begin(other);
  const token = "fixture-delete-confirmation-token";
  f.db.sqlite
    .prepare("INSERT INTO kosmora_data_delete_challenges(owner_id,digest,expires_at) VALUES(?,?,?)")
    .run(
      owner,
      createHash("sha256").update(token).digest("hex"),
      new Date(Date.now() + 60_000).toISOString()
    );
  expect((await privacy.delete(owner, token, "УДАЛИТЬ МОИ ДАННЫЕ")).deleted).toBe(true);
  expect(f.store.row(f.scope)).toBeUndefined();
  expect(f.store.row(other)).toBeDefined();
  expect(
    f.db.sqlite
      .prepare("SELECT id FROM kosmora_service_write_operations WHERE id=?")
      .get(reviewed.operation_id)
  ).toBeUndefined();
});
