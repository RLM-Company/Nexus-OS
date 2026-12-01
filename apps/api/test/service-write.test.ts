import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import {
  AutomationStore,
  EmergencyStopStore,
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

async function fixture(service: "gmail" | "google-calendar" = "gmail") {
  const db = openDatabase(":memory:");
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
    if (readbackUnavailable && writes) return Response.json({}, { status: 503 });
    return Response.json(
      service === "gmail"
        ? { id: "item_123", labelIds: value ? ["STARRED"] : [] }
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
  const createApp = () =>
    buildApp({
      config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin }),
      database: db,
      projectStore: projects,
      policyStore: policy,
      emergencyStopStore: stop,
      serviceAccounts: new ServiceAccounts(store, providers, origin, request)
    });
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
    connect,
    post,
    root,
    writesPath,
    counts: () => ({ writes, reads, refreshes }),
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
    journal: (id = project) => app.inject({ url: writesPath(id) }),
    async preview(
      value = true,
      requestId = randomUUID(),
      binding?: { id: string; version: number }
    ) {
      return post(writesPath(project) + "/preview", {
        request_id: requestId,
        arguments: { target_id: "item_123", value, ...(binding ? { workflow: binding } : {}) }
      });
    },
    action(receipt: WriteReceipt, action = "confirm", id = project) {
      return post(`${writesPath(id)}/${receipt.operation_id}/${action}`, {
        argument_version: receipt.argument_version
      });
    }
  };
}

it.each(["gmail", "google-calendar"] as const)(
  "executes the reviewed %s change once and keeps one inbox receipt after reload",
  async (service) => {
    const f = await fixture(service);
    expect((await f.connect()).statusCode).toBe(200);
    const workflow = new WorkflowStore(f.db.sqlite).create(f.project, owner, {
      name: "Synthetic receipt",
      description: "Test",
      parameters: [],
      nodes: [{ id: "result", title: "Result", goal: "Record the receipt", depends_on: [] }],
      requirements: ["work.files.create"],
      expected_results: ["result.md"]
    });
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

it("completes reconciliation from the durable acknowledgement when initial readback fails", async () => {
  const f = await fixture();
  await f.connect();
  const preview = (await f.preview()).json<WriteReceipt>();
  f.setReadbackUnavailable(true);
  expect((await f.action(preview)).json()).toMatchObject({
    status: "uncertain",
    provider_acknowledged: true
  });
  await f.restart();
  f.setReadbackUnavailable(false);
  expect((await f.action(preview, "reconcile")).json()).toMatchObject({
    status: "completed",
    provider_acknowledged: true
  });
  expect(f.counts().writes).toBe(1);
});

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
  expect((await f.action(revoked)).json()).toEqual({
    error: { code: "SERVICE_CONNECTION_CHANGED" }
  });
  expect(f.counts().writes).toBe(1);
});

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
