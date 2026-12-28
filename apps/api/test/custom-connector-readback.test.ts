import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { openDatabase, runMigrations, PolicyStore, ProjectStore } from "@cosmora/db";
import { it, expect, onTestFinished, vi } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { CustomConnectorHandoff } from "../src/integrations/custom-connector-handoff.js";
import { registerCustomConnectorModeRoutes } from "../src/integrations/custom-connector-mode-routes.js";

const ownerId = "owner-orders";
const origin = "https://app.example.com";
const headers = { origin, "x-kosmora-integration-consent": "explicit" };
const base = "https://inventory.example.com";
const orderRequestBody = {
  required: true,
  content: {
    "application/json": {
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["lines", "assignee"],
        properties: {
          assignee: { type: "string" },
          priority: { type: "integer" },
          lines: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["sku", "qty"],
              properties: { sku: { type: "string" }, qty: { type: "integer" } }
            }
          }
        }
      }
    }
  }
};
const document = JSON.stringify({
  openapi: "3.0.3",
  paths: {
    "/orders/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      get: {},
      patch: { requestBody: orderRequestBody }
    }
  }
});

const mappedDocument = JSON.stringify({
  openapi: "3.0.3",
  paths: {
    "/orders": {
      post: {
        requestBody: orderRequestBody,
        "x-kosmora-readback": { parameter: "order", created_id: "order.id", read_id: "item.id" }
      }
    },
    "/orders/{order}": {
      get: {
        parameters: [{ name: "order", in: "path", required: true, schema: { type: "integer" } }]
      }
    }
  }
});
const readbackScenarios = ["matching", "ignored", "lost", "revoked", "write-only"] as const;
const snapshotScenarios = [
  "protected",
  "conflict",
  "missing",
  "weak",
  "revoked-before-write"
] as const;

async function orderFixture(
  scenario:
    | (typeof readbackScenarios)[number]
    | (typeof snapshotScenarios)[number]
    | "read-only"
    | "mapped"
    | "mapped-mismatch"
) {
  const db = openDatabase(":memory:");
  const server = Fastify();
  onTestFinished(async () => {
    await server.close();
    db.close();
  });
  const snapshot = snapshotScenarios.some((entry) => entry === scenario);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite);
  const projectId = projects.createEmptyProject("fixture", "Orders", ownerId, "ACTIVE").id;
  const scope = { ownerId, projectId };
  const mapped = scenario === "mapped" || scenario === "mapped-mismatch";
  const source = {
    connectorId: "inventory",
    baseUrl: base,
    document: mapped ? mappedDocument : document
  };
  const draft = compileCustomConnectorDraft(source);
  const write = draft.operations.find((op) => op.method === (mapped ? "POST" : "PATCH"))!.id;
  const read = draft.operations.find((op) => op.method === "GET")!.id;
  const drafts = new CustomConnectorStore(db.sqlite);
  drafts.save(scope, source, 0, draft.draft_sha256);
  const modes = new CustomConnectorModeStore(db.sqlite, drafts);
  const settings = { revision: 1, draft_sha256: draft.draft_sha256, lifetime_seconds: 600 };
  const mode = modes.configure(scope, "inventory", {
    ...settings,
    expected_generation: null,
    mode: "chat",
    operations: [write]
  });
  const grants = new CustomConnectorGrantStore(
    db.sqlite,
    drafts,
    new CustomCredentialCipher(Buffer.alloc(32, 3))
  );
  const grant = grants.connect(scope, "inventory", {
    ...settings,
    credential: null,
    operations:
      scenario === "write-only" ? [write] : scenario === "read-only" ? [read] : [write, read],
    max_calls: snapshot ? 3 : 2
  }).grant!;
  const policy = new PolicyStore(db.sqlite);
  const now = new Date().toISOString();
  const profile = policy.ensureProfile(projectId, now)!;
  policy.updateProfile({
    projectId,
    baseLevel: "A5",
    overrides: [],
    expectedVersion: profile.version,
    issuedAt: now
  });
  const approve = () => {
    const pending = policy.listConfirmations(projectId, "PENDING");
    expect(pending).toHaveLength(1);
    const item = pending[0]!;
    expect(
      policy.decideConfirmation({
        confirmationId: item.confirmation_id,
        challengeNonce: item.challenge_nonce,
        decision: "approve",
        decidedBy: ownerId,
        approvalMethod: "session",
        decidedAt: new Date().toISOString()
      }).status
    ).toBe("APPROVED");
  };
  const id = randomUUID();
  const body = (qty: number) => ({
    assignee: "case-owner",
    ...(scenario === "protected" && qty === 5 ? { priority: 2 } : {}),
    lines: [
      { sku: "white", qty },
      { sku: "blue", qty: 4 }
    ]
  });
  const pair = !mapped && scenario !== "matching" && scenario !== "conflict";
  modes.propose(
    scope,
    mode.generation,
    write,
    {
      ...(mapped ? {} : { path: { id: "A1" } }),
      body: body(2),
      ...(pair ? { alternative_body: body(5) } : {})
    },
    id
  );
  const calls: string[] = [];
  let stored: Record<string, unknown> = {};
  const runtime = new CustomConnectorExecution(
    grants,
    policy,
    () => false,
    async (input) => {
      await Promise.resolve();
      input.assertActive();
      calls.push(input.plan.method);
      if (mapped) {
        if (input.plan.method === "POST") {
          expect(input.plan.url).toBe(base + "/orders");
          expect(JSON.parse(input.plan.body!)).toEqual(body(2));
          return {
            status: 201,
            body: { order: { id: 0, ...body(2) }, unrelated: "private-readback-note" }
          };
        }
        expect(input.plan.method).toBe("GET");
        expect(input.plan.url).toBe(base + "/orders/0");
        return {
          status: 200,
          body: {
            item: { id: scenario === "mapped" ? 0 : "0", lines: body(2).lines },
            assignee: "case-owner",
            unrelated: "private-readback-note"
          }
        };
      }
      expect(input.plan.url).toBe(base + "/orders/A1");
      if (input.plan.method === "GET") {
        expect(input.plan.body).toBeUndefined();
        expect(input.ifMatch).toBeUndefined();
        if (snapshot && calls.length === 1) {
          started.resolve();
          await release.promise;
          return {
            status: 200,
            body: {
              ...body(1),
              priority: 1,
              assignee: "previous-owner",
              unrelated: "private-snapshot-note"
            },
            ...(scenario === "missing" ? {} : { etag: scenario === "weak" ? 'W/"v1"' : '"v1"' })
          };
        }
        return { status: 200, body: { ...stored, unrelated: "private-readback-note" } };
      }
      expect(input.ifMatch).toBe(snapshot ? '"v1"' : undefined);
      const selected = body(pair ? 5 : 2);
      expect(JSON.parse(input.plan.body!)).toEqual(selected);
      if (scenario === "conflict") return { status: 412, body: null };
      stored = scenario === "ignored" ? { lines: selected.lines } : selected;
      if (scenario === "lost") throw Error("Lost response after commit");
      return { status: 200, body: { ...selected, url: "https://other.example.com/ignore" } };
    }
  );
  const handoff = new CustomConnectorHandoff(modes, runtime, () => {
    throw Error("unexpected stars");
  });
  registerCustomConnectorModeRoutes(
    server,
    {
      projects,
      origin,
      ownerActive: () => true,
      identityFor: () => ({
        actor_kind: "owner",
        actor_id: ownerId,
        owner_id: ownerId,
        session_id: "fixture",
        authenticated_at: now,
        expires_at: "9999-12-31T23:59:59.999Z",
        assurance: "multi_factor"
      })
    },
    modes,
    handoff
  );
  const path =
    "/api/v1/projects/" +
    projectId +
    "/integrations/custom-mode/proposals/" +
    mode.generation +
    "/" +
    id;
  const request = async (route?: string, payload: Record<string, unknown> = {}) => {
    const response = route
      ? await server.inject({
          method: "POST",
          headers,
          url: path + route,
          payload: { grant_generation: grant.generation, ...payload }
        })
      : await server.inject({ method: "GET", headers, url: path });
    expect(response.body).not.toContain("private-snapshot-note");
    expect(response.body).not.toContain("private-readback-note");
    expect(response.body).not.toContain("sealed_version");
    if (route !== "/snapshot") expect(response.body).not.toContain("previous-owner");
    expect(response.body).not.toContain("v1");
    expect(response.headers.etag).toBeUndefined();
    return response;
  };
  const choice = pair ? { variant: "alternative" } : {};
  return {
    post: (route: string, payload?: Record<string, unknown>) => request(route, payload),
    review: () => request(),
    // Call both entry points in the same tick, before either async policy
    // evaluation can persist the first confirmation.
    race: (snapshotFirst: boolean) => {
      const readPlan = handoff.previewSnapshot(scope, mode.generation, id, grant.generation);
      const writePlan = handoff.preview(
        scope,
        mode.generation,
        id,
        grant.generation,
        "alternative"
      );
      const capture = () =>
        handoff.snapshot(
          scope,
          mode.generation,
          id,
          grant.generation,
          readPlan.reviewed_plan_sha256,
          () => {}
        );
      const update = () =>
        handoff.invoke(
          scope,
          mode.generation,
          id,
          grant.generation,
          writePlan.reviewed_plan_sha256,
          () => {},
          "alternative"
        );
      return Promise.allSettled(snapshotFirst ? [capture(), update()] : [update(), capture()]);
    },
    choice,
    approve,
    calls,
    read,
    write,
    started,
    release,
    revoke: () => grants.revoke(scope, "inventory", grant.generation),
    admitted: () => grants.status(scope, "inventory").grant!.calls_admitted
  };
}

it.each(["read-only", "write-only"] as const)(
  "requires both operations before requesting a protected write (%s)",
  async (scenario) => {
    const { post, calls, admitted } = await orderFixture(scenario);
    expect((await post("/snapshot-preview")).statusCode).toBe(409);
    expect((await post("/snapshot", { reviewed_plan_sha256: "d".repeat(64) })).statusCode).toBe(
      409
    );
    expect(calls).toEqual([]);
    expect(admitted()).toBe(0);
  }
);

it.each([true, false])(
  "admits a single confirmation when capture and update race (snapshot first %s)",
  async (first) => {
    const { race, approve, calls, review } = await orderFixture("protected");
    const [winner, other] = await race(first);
    expect(winner).toMatchObject({
      status: "fulfilled",
      value: { status: "WAITING_CONFIRMATION" }
    });
    expect(other.status).toBe("rejected");
    expect(calls).toEqual([]);
    approve();
    const saved = (await review()).json<unknown>();
    expect(saved).toMatchObject(
      first ? { snapshot: { status: "READY" } } : { decision: { status: "READY" } }
    );
    expect(saved).not.toHaveProperty(first ? "decision" : "snapshot");
  }
);

it("hides expired snapshot confirmation IDs on refresh and resubmission", async () => {
  const { post, review, calls } = await orderFixture("protected");
  const plan = (await post("/snapshot-preview")).json<{ reviewed_plan_sha256: string }>();
  const submit = () => post("/snapshot", { reviewed_plan_sha256: plan.reviewed_plan_sha256 });
  expect((await submit()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
  const until = Date.now() + 60 * 60 * 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(until);
  try {
    const snapshot = (await review()).json<{ snapshot: unknown }>().snapshot;
    expect(snapshot).toEqual({ status: "PAUSED", version_available: false });
    const retry = (await submit()).json<unknown>();
    expect(retry).toMatchObject({ status: "PAUSED" });
    expect(retry).not.toHaveProperty("confirmation_id");
    expect(calls).toEqual([]);
  } finally {
    clock.mockRestore();
  }
});

it.each(["mapped", "mapped-mismatch"] as const)(
  "Chat verifies a nested ID of zero with an independent, typed GET (%s)",
  async (scenario) => {
    const { post, review, approve, calls, admitted, revoke } = await orderFixture(scenario);
    const plan = await post("/execution-preview");
    const write = {
      reviewed_plan_sha256: plan.json<{ reviewed_plan_sha256: string }>().reviewed_plan_sha256
    };
    const send = () => post("/execute", write);
    expect((await send()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect(calls).toEqual([]);
    approve();
    const response = await send();
    expect(response.json()).toMatchObject({
      status: "EXECUTED",
      created_record_id: 0,
      response_available: false
    });
    expect((await review()).json()).toMatchObject({ decision: { created_record_id: 0 } });
    const read = await post("/readback-preview");
    expect(read.json()).toMatchObject({
      plan: { method: "GET", url: base + "/orders/0" },
      network_dispatched: false
    });
    expect((await post("/readback", write)).statusCode).toBe(409);
    const verify = () =>
      post("/readback", {
        reviewed_plan_sha256: read.json<{ reviewed_plan_sha256: string }>().reviewed_plan_sha256
      });
    expect((await verify()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect(calls).toEqual(["POST"]);
    approve();
    const checked = await verify();
    const comparison =
      scenario === "mapped"
        ? { state: "partial", missing: ["assignee"] }
        : { state: "unavailable" };
    expect(checked.json()).toMatchObject({ response_comparison: comparison });
    const saved = (await review()).json<unknown>();
    const receipt =
      scenario === "mapped"
        ? { state: "partial", missing: 1, different: 0 }
        : { state: "unavailable", identity_unconfirmed: true, missing: 0, different: 0 };
    expect(checked.json()).toMatchObject({ receipt: { readback: receipt } });
    expect(saved).toMatchObject({ readback: { replayed: true, receipt: { readback: receipt } } });
    if (scenario === "mapped") {
      expect(saved).toMatchObject({ readback: { response_comparison: comparison } });
      expect(saved).not.toHaveProperty("readback.receipt.readback.identity_unconfirmed");
    } else {
      expect(saved).not.toHaveProperty("readback.response_comparison");
    }
    expect((await send()).json()).toMatchObject({ replayed: true, created_record_id: 0 });
    expect(admitted()).toBe(2);
    revoke();
    expect((await review()).json()).not.toHaveProperty("decision.created_record_id");
    expect((await post("/readback-preview")).statusCode).toBe(409);
    expect(calls).toEqual(["POST", "GET"]);
  }
);

it.each(readbackScenarios)(
  "reconciles an order through an independent approved GET (%s)",
  async (scenario) => {
    const { post, review, choice, approve, calls, read, revoke, admitted } =
      await orderFixture(scenario);
    if (scenario === "write-only") expect((await post("/snapshot-preview")).statusCode).toBe(409);
    const { reviewed_plan_sha256 } = (await post("/execution-preview", choice)).json<{
      reviewed_plan_sha256: string;
    }>();
    const send = () => post("/execute", { ...choice, reviewed_plan_sha256 });
    expect((await send()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect((await post("/readback-preview")).statusCode).toBe(409);
    expect(calls).toEqual([]);
    approve();
    const result = await send();
    expect(result.json()).toMatchObject({
      status: scenario === "lost" ? "RECOVERY_REQUIRED" : "EXECUTED"
    });
    expect(calls).toEqual(["PATCH"]);
    const preview = await post("/readback-preview");
    if (scenario === "write-only") {
      expect(preview.statusCode).toBe(409);
      expect(calls).toEqual(["PATCH"]);
      return;
    }
    expect(preview.json()).toMatchObject({
      plan: { method: "GET", url: base + "/orders/A1", operation_id: read },
      network_dispatched: false
    });
    expect((await post("/readback", { reviewed_plan_sha256 })).statusCode).toBe(409);
    const check = () =>
      post("/readback", {
        reviewed_plan_sha256: preview.json<{ reviewed_plan_sha256: string }>().reviewed_plan_sha256
      });
    expect((await check()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect(calls).toEqual(["PATCH"]);
    approve();
    if (scenario === "revoked") {
      revoke();
      expect((await check()).statusCode).toBe(409);
      expect(calls).toEqual(["PATCH"]);
      return;
    }
    const confirmed = await check();
    const state = scenario === "ignored" ? "partial" : "matching";
    expect(confirmed.json()).toMatchObject({
      status: "EXECUTED",
      response_comparison: { state, missing: scenario === "ignored" ? ["assignee"] : [] },
      receipt: { readback: { state } }
    });
    expect(confirmed.body).not.toContain("case-owner");
    if (scenario === "ignored") {
      expect((await review()).json()).toMatchObject({
        readback: { response_comparison: { state: "partial", missing: ["assignee"] } }
      });
    }
    expect((await check()).json()).toMatchObject({
      status: "EXECUTED",
      replayed: true,
      ...(scenario === "ignored"
        ? { response_comparison: { state: "partial", missing: ["assignee"] } }
        : {}),
      receipt: { readback: { state } }
    });
    expect((await send()).json()).toMatchObject({
      status: scenario === "lost" ? "RECOVERY_REQUIRED" : "EXECUTED"
    });
    expect(calls).toEqual(["PATCH", "GET"]);
    expect(admitted()).toBe(2);
  }
);

it.each(snapshotScenarios)(
  "binds PATCH to the version from a separately approved GET (%s)",
  async (scenario) => {
    const {
      post,
      review,
      choice,
      approve,
      calls,
      read,
      write,
      started,
      release,
      revoke,
      admitted
    } = await orderFixture(scenario);
    type Preview = { reviewed_plan_sha256: string };
    const previewWrite = () => post("/execution-preview", choice);
    const original = (await previewWrite()).json<Preview>().reviewed_plan_sha256;
    expect(original).toMatch(/^[a-f0-9]{64}$/u);
    const staleWrite = () => post("/execute", { ...choice, reviewed_plan_sha256: original });
    const assertBlocked = async () => {
      const [preview, execute] = await Promise.all([previewWrite(), staleWrite()]);
      expect(preview.statusCode).toBe(409);
      expect(execute.statusCode).toBe(409);
    };

    const preview = await post("/snapshot-preview");
    const getPlan = { method: "GET", url: base + "/orders/A1", operation_id: read };
    expect(preview.json()).toMatchObject({
      plan: getPlan,
      network_dispatched: false,
      confirmation_required: true
    });
    expect(preview.body).not.toContain("case-owner");
    expect((await post("/snapshot", { reviewed_plan_sha256: original })).statusCode).toBe(409);
    const capture = () =>
      post("/snapshot", { reviewed_plan_sha256: preview.json<Preview>().reviewed_plan_sha256 });
    expect((await capture()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    await assertBlocked();
    expect(calls).toEqual([]);
    approve();
    const pending = capture();
    try {
      // Try the old digest while the approved GET still has no response.
      await Promise.race([started.promise, pending]);
      expect(calls).toEqual(["GET"]);
      await assertBlocked();
    } finally {
      release.resolve();
    }
    const available = scenario !== "missing" && scenario !== "weak";
    const captured = await pending;
    expect(captured.json()).toMatchObject({ status: "EXECUTED", version_available: available });
    if (available)
      expect(captured.json<{ before: unknown }>().before).toEqual({
        assignee: "previous-owner",
        ...(scenario === "protected" ? { priority: 1 } : {})
      });
    else expect(captured.json()).not.toHaveProperty("before");
    const replay = await capture();
    expect(replay.json()).toMatchObject({
      status: "EXECUTED",
      replayed: true,
      version_available: available
    });
    expect(replay.json()).not.toHaveProperty("before");
    expect((await review()).json()).toMatchObject({
      snapshot: { status: "SUCCEEDED", version_available: available }
    });
    expect(calls).toEqual(["GET"]);
    expect(admitted()).toBe(1);
    if (!available) {
      await assertBlocked();
      expect(calls).toEqual(["GET"]);
      return;
    }

    expect((await staleWrite()).statusCode).toBe(409);
    const protectedPreview = await previewWrite();
    expect(protectedPreview.json()).toMatchObject({
      plan: { method: "PATCH", url: base + "/orders/A1", operation_id: write },
      protected_write: true,
      network_dispatched: false
    });
    const { reviewed_plan_sha256 } = protectedPreview.json<Preview>();
    expect(reviewed_plan_sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(reviewed_plan_sha256).not.toBe(original);
    const send = () => post("/execute", { ...choice, reviewed_plan_sha256 });
    expect((await send()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect(calls).toEqual(["GET"]);
    approve();
    if (scenario === "revoked-before-write") {
      revoke();
      expect((await send()).statusCode).toBe(409);
      expect(calls).toEqual(["GET"]);
      return;
    }
    const status = scenario === "conflict" ? "VERSION_CONFLICT" : "EXECUTED";
    expect((await send()).json()).toMatchObject({ status });
    expect((await send()).json()).toMatchObject({ status, replayed: true });
    expect(calls).toEqual(["GET", "PATCH"]);
    expect(admitted()).toBe(2);
    if (scenario === "conflict") {
      expect((await review()).json()).toMatchObject({ decision: { status: "VERSION_CONFLICT" } });
      expect((await post("/readback-preview")).statusCode).toBe(409);
      return;
    }

    const readback = await post("/readback-preview");
    expect(readback.json()).toMatchObject({ plan: getPlan, network_dispatched: false });
    const verify = () =>
      post("/readback", { reviewed_plan_sha256: readback.json<Preview>().reviewed_plan_sha256 });
    expect((await verify()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect(calls).toEqual(["GET", "PATCH"]);
    approve();
    const verified = await verify();
    expect(verified.json()).toMatchObject({
      status: "EXECUTED",
      response_comparison: { state: "matching" },
      receipt: { readback: { state: "matching" } }
    });
    expect(verified.body).not.toContain("case-owner");
    expect(calls).toEqual(["GET", "PATCH", "GET"]);
    expect(admitted()).toBe(3);
  }
);
