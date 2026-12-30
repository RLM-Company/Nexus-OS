import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orderWorkBrief, parseOrder, reviewStock } from "@cosmora/core/order-review";
import { loadServerConfig } from "@cosmora/config";
import { ProjectStore, IdentityStore, EmergencyStopStore, StarsMissionStore } from "@cosmora/db";
import { connectorDatabase } from "./fixtures/isolated-connector-database.js";
import { expect, it, onTestFinished } from "vitest";
import { buildApp } from "../src/app.js";
import { BearerSessionIdentityResolver } from "../src/identity.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { customConnectorGrantPrivacy } from "../src/integrations/custom-connector-grant-privacy.js";
import { OrderInbox, orderChunk } from "../src/integrations/custom-connector-orders.js";

const source = {
  baseUrl: "https://shop.example.com/v1",
  connectorId: "shop",
  document: JSON.stringify({ openapi: "3.0.3", paths: { "/orders": { get: {} } } })
};
const draft = compileCustomConnectorDraft(source);
const ownerId = "owner-a";
const partId = "dld_" + "1".repeat(24);
const checksum = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const file = (lines = 2) =>
  Buffer.from(
    JSON.stringify(
      {
        order_id: "A42",
        currency: "RUB",
        items: Array.from({ length: lines }, (_, i) => ({
          sku: "sku-" + i,
          quantity: 2,
          unit_price_kopecks: 173
        }))
      },
      null,
      2
    )
  );
function headers(
  feed: { feed_id: string; secret: string },
  bytes: Buffer,
  offset = 0,
  patch: Record<string, unknown> = {},
  time = Date.now()
) {
  const payload = JSON.stringify({
    event: "order.json.v1",
    feed_id: feed.feed_id,
    source: source.baseUrl,
    delivery_id: partId,
    content_type: "application/json",
    size_bytes: bytes.length,
    sha256: checksum(bytes),
    offset,
    data: bytes.subarray(offset, offset + orderChunk).toString("base64"),
    ...patch
  });
  const timestamp = String(Math.floor(time / 1000));
  const signature = createHmac("sha256", feed.secret)
    .update(timestamp + ".")
    .update(payload)
    .digest("hex");
  const delivery = typeof patch.delivery_id === "string" ? patch.delivery_id : partId;
  return {
    payload,
    auth: { timestamp, signature, delivery },
    headers: {
      "content-type": "application/json",
      "x-kosmora-timestamp": timestamp,
      "x-kosmora-signature": signature,
      "x-kosmora-delivery-id": delivery
    }
  };
}
async function fixture(filename = ":memory:", key = randomBytes(32), existing?: string) {
  const db = await connectorDatabase(filename);
  const projects = new ProjectStore(db.sqlite);
  const projectId =
    existing ?? projects.createEmptyProject("fixture", "Orders", ownerId, "ACTIVE").id;
  const scope = { ownerId, projectId };
  const drafts = new CustomConnectorStore(db.sqlite);
  if (!existing) drafts.save(scope, source, 0, draft.draft_sha256);
  const stop = new EmergencyStopStore(db.sqlite);
  let now = Date.now();
  const inbox = new OrderInbox(
    db.sqlite,
    drafts,
    new CustomCredentialCipher(key),
    (s) => !!stop.getBlockingStop(s.projectId, s.ownerId),
    () => now
  );
  const create = () => inbox.create(scope, "shop", 1, draft.draft_sha256);
  const inspect = () => inbox.inspect(scope, "shop", 1);
  return {
    db,
    projects,
    projectId,
    scope,
    drafts,
    stop,
    inbox,
    create,
    inspect,
    advance: (ms: number) => {
      now += ms;
    }
  };
}
function accept(
  inbox: OrderInbox,
  feed: { feed_id: string; secret: string },
  bytes: Buffer,
  offset = 0,
  patch: Record<string, unknown> = {},
  time?: number
) {
  const delivery = headers(feed, bytes, offset, patch, time);
  return inbox.receive(feed.feed_id, Buffer.from(delivery.payload), delivery.auth);
}
it("saves byte progress across a true close and reopen and never duplicates the order", async () => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-orders-"));
  const filename = join(root, "resume.sqlite"),
    key = randomBytes(32);
  let f = await fixture(filename, key);
  try {
    const feed = f.create(),
      bytes = file(650);
    expect(bytes.length).toBeGreaterThan(2 * orderChunk);
    expect(() => accept(f.inbox, feed, bytes, orderChunk)).toThrow("ORDER_OFFSET");
    expect(accept(f.inbox, feed, bytes)).toMatchObject({
      state: "receiving",
      received: orderChunk,
      duplicate: false
    });
    const first = f.inspect().files[0]!;
    expect(() => f.inbox.download(f.scope, "shop", feed.feed_id, first.file_id)).toThrow(
      "ORDER_FILE_MISSING"
    );
    const partial = await customConnectorGrantPrivacy(f.db.sqlite).export(ownerId);
    expect(partial.originals[0]).toMatchObject({
      size_bytes: orderChunk,
      content_type: "application/octet-stream"
    });
    f.db.close();
    f = await fixture(filename, key, f.projectId);
    expect(f.inspect().files[0]?.received).toBe(orderChunk);
    expect(accept(f.inbox, feed, bytes)).toMatchObject({ received: orderChunk, duplicate: true });
    expect(() =>
      accept(f.inbox, feed, bytes, 0, { data: Buffer.alloc(orderChunk).toString("base64") })
    ).toThrow("ORDER_CHANGED");
    for (let i = orderChunk; i < bytes.length; i += orderChunk) accept(f.inbox, feed, bytes, i);
    const complete = f.inspect().files;
    expect(complete).toHaveLength(1);
    expect(complete[0]).toMatchObject({
      file_id: first.file_id,
      state: "ready",
      order_id: "A42",
      line_count: 650,
      total_kopecks: 650 * 346,
      received: bytes.length
    });
    expect(
      Buffer.from(f.inbox.download(f.scope, "shop", feed.feed_id, first.file_id).file.payload)
    ).toEqual(bytes);
    expect(accept(f.inbox, feed, bytes)).toMatchObject({
      state: "ready",
      received: bytes.length,
      duplicate: true
    });
    expect(() => accept(f.inbox, feed, bytes, 0, { delivery_id: "dld_" + "b".repeat(24) })).toThrow(
      "ORDER_DUPLICATE"
    );
    expect(() =>
      accept(f.inbox, feed, file(1), 0, { delivery_id: "dld_" + "c".repeat(24) })
    ).toThrow("ORDER_DUPLICATE");
    expect(() => f.inbox.cancel(f.scope, "shop", feed.feed_id, first.file_id)).toThrow(
      "ORDER_CHANGED"
    );
  } finally {
    f.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it("verifies signatures, freshness, scope and exact bytes before accepting any file", async () => {
  const f = await fixture();
  try {
    const feed = f.create(),
      bytes = file(),
      signed = headers(feed, bytes);
    for (const auth of [
      { ...signed.auth, timestamp: undefined },
      { ...signed.auth, signature: "0".repeat(64) },
      { ...signed.auth, delivery: "dld_" + "a".repeat(24) }
    ])
      expect(() => f.inbox.receive(feed.feed_id, Buffer.from(signed.payload), auth)).toThrow();
    expect(() =>
      f.inbox.receive(feed.feed_id, Buffer.from(signed.payload + " "), signed.auth)
    ).toThrow("ORDER_SIGNATURE");
    for (const delta of [-301000, 302000])
      expect(() => accept(f.inbox, feed, bytes, 0, {}, Date.now() + delta)).toThrow(
        "ORDER_SIGNATURE"
      );
    for (const patch of [
      { source: "https://another.example.com" },
      { feed_id: randomUUID() },
      { event: "other" },
      { content_type: "text/html" },
      { size_bytes: 262145 },
      { size_bytes: bytes.length + 1 },
      { data: "invalid" },
      { offset: 1 },
      { unexpected: true },
      { sha256: "a".repeat(64) }
    ])
      expect(() => accept(f.inbox, feed, bytes, 0, patch)).toThrow();
    for (const bad of [
      "<script>",
      "{}",
      '{"order_id":"bad","order_id":"A42","currency":"RUB","items":[{"sku":"A","quantity":1,"unit_price_kopecks":0}]}',
      bytes.toString().replace("173", "-3"),
      bytes.toString().replace("RUB", "USD"),
      bytes.toString().replace("sku-0", "../x"),
      bytes.toString().replace("173", "0.2")
    ])
      expect(() => accept(f.inbox, feed, Buffer.from(bad))).toThrow();
    expect(f.inspect().files).toEqual([]);
    expect(() => f.create()).toThrow("ORDER_FEED_EXISTS");
    expect(() => f.inbox.revoke(f.scope, "shop", randomUUID())).toThrow("ORDER_FEED_MISSING");
    expect(accept(f.inbox, feed, bytes)).toMatchObject({ state: "ready" });
    const entry = f.inspect().files[0]!;
    f.db.sqlite
      .prepare("UPDATE kosmora_order_files SET payload=zeroblob(received) WHERE file_id=?")
      .run(entry.file_id);
    expect(() => f.inbox.download(f.scope, "shop", feed.feed_id, entry.file_id)).toThrow(
      "ORDER_CHECKSUM"
    );
  } finally {
    f.db.close();
  }
});
it("refuses late chunks after cancellation, expiry, revocation, schema change or emergency stop", async () => {
  const f = await fixture();
  try {
    const feed = f.create(),
      bytes = file(350);
    accept(f.inbox, feed, bytes);
    f.inbox.cancel(f.scope, "shop", feed.feed_id, f.inspect().files[0]!.file_id);
    expect(() => accept(f.inbox, feed, bytes)).toThrow("ORDER_CHANGED");
    expect(f.inspect().files[0]).toMatchObject({ received: 0, state: "cancelled" });
    f.inbox.revoke(f.scope, "shop", feed.feed_id);
    const second = f.create();
    expect(() => accept(f.inbox, feed, bytes)).toThrow("ORDER_SIGNATURE");
    expect(() => accept(f.inbox, { ...second, secret: feed.secret }, bytes)).toThrow(
      "ORDER_SIGNATURE"
    );
    f.advance(86401000);
    expect(() => accept(f.inbox, second, bytes, 0, {}, Date.now() + 86401000)).toThrow(
      "ORDER_SIGNATURE"
    );
    expect(f.inspect().feed?.expired).toBe(true);
    f.inbox.revoke(f.scope, "shop", second.feed_id);
    const third = f.create();
    f.stop.activateProject(f.projectId, "test only", ownerId, ownerId);
    expect(() => accept(f.inbox, third, bytes, 0, {}, Date.now() + 86401000)).toThrow(
      "ORDER_STOPPED"
    );
    // Saving identical material is idempotent and keeps its grant.
    expect(f.drafts.save(f.scope, source, 1, draft.draft_sha256).revision).toBe(1);
    expect(f.inspect().feed?.feed_id).toBe(third.feed_id);
    const changed = { ...source, baseUrl: "https://shop.example.com/v2" };
    expect(
      f.drafts.save(f.scope, changed, 1, compileCustomConnectorDraft(changed).draft_sha256).revision
    ).toBe(2);
    expect(() => accept(f.inbox, third, bytes, 0, {}, Date.now() + 86401000)).toThrow(
      "ORDER_SIGNATURE"
    );
    expect(f.db.sqlite.prepare("SELECT count(*) n FROM kosmora_order_feeds").get()?.n).toBe(0);
    expect(() => f.create()).toThrow("ORDER_STOPPED");
  } finally {
    f.db.close();
  }
});
it("exports originals only to the owner, excludes secrets and fences deletion", async () => {
  const f = await fixture();
  try {
    const feed = f.create();
    accept(f.inbox, feed, file());
    const privacy = customConnectorGrantPrivacy(f.db.sqlite),
      data = await privacy.export(ownerId);
    expect(JSON.stringify(data)).not.toContain(feed.secret);
    expect(JSON.stringify(data)).not.toMatch(/secret_ciphertext|sku-0|payload/);
    expect(JSON.stringify(f.inspect())).not.toContain(feed.secret);
    const original = data.originals[0]!;
    expect(original).toMatchObject({ sha256: checksum(file()), content_type: "application/json" });
    expect(await privacy.readBinary!("owner-b", original.id)).toBeNull();
    expect((await privacy.readBinary!(ownerId, original.id))?.original).toEqual(original);
    f.db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES (?,1,'deleting','fixture',datetime('now'),datetime('now'))"
      )
      .run(ownerId);
    expect(() => accept(f.inbox, feed, file())).toThrow("CUSTOM_OWNER_FENCED");
    await privacy.delete(ownerId, 1);
    expect((await privacy.export(ownerId)).originals).toEqual([]);
    expect(f.db.sqlite.prepare("SELECT count(*) n FROM kosmora_order_files").get()?.n).toBe(0);
  } finally {
    f.db.close();
  }
});
async function apiFixture() {
  const f = await fixture();
  const config = loadServerConfig({ NODE_ENV: "test" });
  const identities = new IdentityStore(f.db.sqlite);
  identities.registerActor(ownerId, ownerId, "owner");
  identities.registerActor("owner-b", "owner-b", "owner");
  const auth = (owner: string, assurance: "multi_factor" | "single_factor") =>
    "Bearer " +
    identities.issueSession({ ownerId: owner, actorId: owner, assurance, ttlMs: 120000 }).token;
  const authorization = auth(ownerId, "multi_factor");
  const missions = new StarsMissionStore(f.db.sqlite);
  const app = buildApp({
    starsMissionStore: missions,
    config,
    database: f.db,
    projectStore: f.projects,
    identityStore: identities,
    emergencyStopStore: f.stop,
    identityResolver: new BearerSessionIdentityResolver(identities),
    customConnectorStore: f.drafts,
    orderInbox: f.inbox
  });
  const base = "/api/v1/projects/" + f.projectId + "/integrations/custom/shop/order-inbox";
  const admin = {
    authorization,
    origin: new URL(config.webOrigin).origin,
    "x-kosmora-integration-consent": "explicit"
  };
  return { f, app, base, admin, auth, missions };
}
it("runs the real API routes with authenticated owners and an anonymous signed shop, isolated from other routes", async () => {
  const { f, app, base, admin, auth } = await apiFixture();
  try {
    const payload = { revision: 1, draft_sha256: draft.draft_sha256 };
    const create = (h: Record<string, string>) =>
      app.inject({ method: "POST", url: base, headers: h, payload });
    expect((await create({})).statusCode).toBe(401);
    expect(
      (await create({ ...admin, authorization: auth("owner-b", "multi_factor") })).statusCode
    ).toBe(404);
    expect((await create({ ...admin, origin: "https://other.example.com" })).statusCode).toBe(403);
    expect(
      (await create({ ...admin, authorization: auth(ownerId, "single_factor") })).statusCode
    ).toBe(403);
    expect((await create({ ...admin, "x-kosmora-integration-consent": "no" })).statusCode).toBe(
      403
    );
    const created = await create(admin);
    expect(created.statusCode, created.body).toBe(200);
    expect(created.headers["cache-control"]).toContain("no-store");
    const feed = created.json<{ feed_id: string; secret: string }>();
    const url = "/api/v1/integrations/order-events/" + feed.feed_id;
    const signed = headers(feed, file());
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/extra",
          headers: signed.headers,
          payload: signed.payload
        })
      ).statusCode
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "POST",
          url,
          headers: { "content-type": "application/json" },
          payload: signed.payload
        })
      ).statusCode
    ).toBe(401);
    const deliver = () =>
      app.inject({ method: "POST", url, headers: signed.headers, payload: signed.payload });
    const [first, again] = await Promise.all([deliver(), deliver()]);
    expect(
      [first, again].map((response) => response.json<{ duplicate: boolean }>().duplicate).sort()
    ).toEqual([false, true]);
    const list = await app.inject({ url: base + "?revision=1", headers: admin });
    expect(list.body).not.toContain(feed.secret);
    const doc =
      base +
      "/" +
      feed.feed_id +
      "/files/" +
      list.json<{ files: [{ file_id: string }] }>().files[0].file_id;
    const received = await app.inject({ url: doc, headers: admin });
    expect(received.rawPayload).toEqual(file());
    expect(received.headers["x-kosmora-sha256"]).toBe(checksum(file()));
    expect(received.headers["x-kosmora-source"]).toBe(encodeURIComponent(source.baseUrl));
    expect(
      (await app.inject({ url: doc, headers: { authorization: auth("owner-b", "multi_factor") } }))
        .statusCode
    ).toBe(404);
    expect(
      (await app.inject({ method: "DELETE", url: base + "/" + feed.feed_id, headers: admin }))
        .statusCode
    ).toBe(200);
    expect((await deliver()).statusCode).toBe(401);
    expect((await app.inject({ url: doc, headers: admin })).statusCode).toBe(404);
  } finally {
    await app.close();
    f.db.close();
  }
});

const stock = "sku-0;2\nsku-1;1";

async function missionFixture(bytes = file()) {
  const { f, app, base, admin, auth, missions } = await apiFixture();
  onTestFinished(async () => {
    await app.close();
    f.db.close();
  });
  const feed = f.create();
  expect(accept(f.inbox, feed, bytes)).toMatchObject({ state: "ready" });
  const item = f.inspect().files[0]!;
  const url = base + "/" + feed.feed_id + "/files/" + item.file_id + "/stars";
  const parsed = parseOrder(bytes);
  const brief = orderWorkBrief(parsed, reviewStock(parsed, stock));
  const body = {
    action: "prepare",
    revision: 1,
    draft_sha256: draft.draft_sha256,
    file_sha256: checksum(bytes),
    stock,
    reviewed_brief_sha256: checksum(Buffer.from(brief ?? ""))
  };
  const submit = (patch: Record<string, unknown> = {}, headers: Record<string, string> = admin) =>
    app.inject({ method: "POST", url, headers, payload: { ...body, ...patch } });
  return { f, app, admin, auth, missions, submit, brief, feed, item };
}

it("prepares one project-scoped Stars order plan and recovers a lost reply without starting work", async () => {
  const { f, app, admin, auth, missions, submit, brief, feed } = await missionFixture();
  const lookup = () => submit({ action: "lookup" });
  const absent = await lookup();
  expect(absent.statusCode, absent.body).toBe(200);
  expect(absent.json()).toMatchObject({
    created: false,
    team_scope: f.projectId,
    mission_id: null
  });
  expect(missions.list(ownerId)).toHaveLength(0);

  const replies = await Promise.all([submit(), submit()]);
  for (const response of replies) {
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toContain("no-store");
    expect(response.body).not.toContain(feed.secret);
    expect(response.body).not.toContain("sku-0");
  }
  expect(replies.map((r) => r.json<{ created: boolean }>().created).sort()).toEqual([false, true]);
  const { mission_id } = replies[0].json<{ mission_id: string }>();
  expect(mission_id).toMatch(/^mission-order-[a-f0-9]{64}$/u);
  expect(replies[1].json()).toMatchObject({ mission_id, team_scope: f.projectId });
  const original = missions.get(mission_id, ownerId);
  expect(original).toMatchObject({
    id: mission_id,
    goal: brief,
    team_scope: f.projectId,
    stage: "working",
    dependencies: { manager: ["pricing", "stock"] }
  });
  expect(original).toHaveProperty(["brief", "input_versions", "0"], checksum(file()));
  expect(original?.agents).toHaveLength(3);
  for (const id of ["manager", "pricing", "stock"])
    expect(original?.agents).toContainEqual(
      expect.objectContaining({
        id,
        role: id === "manager" ? "manager" : "executor",
        context_scopes: [f.projectId]
      })
    );
  expect(original).not.toHaveProperty("execution");
  expect(JSON.stringify(original)).not.toContain(feed.secret);
  const missionUrl = "/api/v1/stars/missions/" + mission_id;
  const opened = await app.inject({ url: missionUrl, headers: admin });
  expect(opened.statusCode, opened.body).toBe(200);
  expect(opened.json()).toMatchObject({
    id: mission_id,
    team_scope: f.projectId,
    goal: brief,
    admission_goal: brief,
    order_review: { order_id: "A42", total_kopecks: 692, line_count: 2, shortages: 1, unknown: 0 },
    team_binding: { project_id: f.projectId, activated: false },
    dependencies: { manager: ["pricing", "stock"] }
  });
  expect(opened.json()).not.toHaveProperty("execution");
  expect(opened.json()).not.toHaveProperty("execution_status");
  const saved = await app.inject({ url: "/api/v1/stars/missions", headers: admin });
  expect(saved.statusCode).toBe(200);
  expect(saved.json<{ items: unknown[] }>().items).toMatchObject([
    {
      id: mission_id,
      order_review: opened.json<{ order_review: unknown }>().order_review,
      admission_goal: brief
    }
  ]);
  expect(
    (
      await app.inject({
        url: missionUrl,
        headers: { authorization: auth("owner-b", "multi_factor") }
      })
    ).statusCode
  ).toBe(404);

  for (const replay of [await lookup(), await submit()]) {
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toMatchObject({ mission_id, created: false, team_scope: f.projectId });
  }
  expect(missions.list(ownerId)).toEqual([original]);
  f.inbox.revoke(f.scope, "shop", feed.feed_id);
  expect((await lookup()).statusCode).toBe(404);
  expect((await submit()).statusCode).toBe(404);
  expect(missions.list(ownerId)).toEqual([original]);
});

it("requires a fresh owner decision and rechecks the signed bytes, connector and inventory before saving a Stars plan", async () => {
  const { f, admin, auth, missions, submit, item } = await missionFixture();
  expect((await submit({}, {})).statusCode).toBe(401);
  expect(
    (await submit({}, { ...admin, authorization: auth("owner-b", "multi_factor") })).statusCode
  ).toBe(404);
  expect(
    (await submit({}, { ...admin, authorization: auth(ownerId, "single_factor") })).statusCode
  ).toBe(403);
  expect((await submit({}, { ...admin, origin: "https://other.example.com" })).statusCode).toBe(
    403
  );
  expect((await submit({}, { ...admin, "x-kosmora-integration-consent": "no" })).statusCode).toBe(
    403
  );
  for (const extra of [{ goal: "arbitrary" }, { team_scope: "other" }, { execute: true }])
    expect((await submit(extra)).statusCode).toBe(400);
  const stale = "0".repeat(64);
  for (const patch of [
    { revision: 2 },
    { draft_sha256: stale },
    { file_sha256: stale },
    { reviewed_brief_sha256: stale },
    { stock: "sku-0;2\nsku-1;3" },
    { stock: "unknown;1" }
  ]) {
    const rejected = await submit(patch);
    expect([409, 422], rejected.body).toContain(rejected.statusCode);
  }
  f.db.sqlite
    .prepare("UPDATE kosmora_order_files SET payload=zeroblob(received) WHERE file_id=?")
    .run(item.file_id);
  expect((await submit()).statusCode).toBe(422);
  f.db.sqlite
    .prepare("UPDATE kosmora_order_files SET payload=? WHERE file_id=?")
    .run(file(), item.file_id);
  f.stop.activateProject(f.projectId, "test only", ownerId, ownerId);
  expect((await submit()).statusCode).toBe(409);
  expect(missions.list(ownerId)).toHaveLength(0);
});

it("never silently truncates a signed order that exceeds the Stars goal length", async () => {
  const { brief, submit, missions } = await missionFixture(file(88));
  expect(brief).toBeNull();
  const response = await submit();
  expect(response.statusCode, response.body).toBe(422);
  expect(missions.list(ownerId)).toHaveLength(0);
});

it("separates changed stock after review and refuses a handoff after feed expiry", async () => {
  const { f, missions, submit } = await missionFixture();
  const first = await submit();
  expect(first.statusCode, first.body).toBe(200);
  const original = first.json<{ mission_id: string }>().mission_id;
  const parsed = parseOrder(file());
  const revised = "sku-1;3\nsku-0;2";
  const changed = orderWorkBrief(parsed, reviewStock(parsed, revised))!;
  const update = { stock: revised, reviewed_brief_sha256: checksum(Buffer.from(changed)) };
  expect((await submit({ action: "lookup", ...update })).json()).toMatchObject({
    created: false,
    mission_id: null
  });
  expect(missions.list(ownerId)).toHaveLength(1);
  const second = await submit(update);
  expect(second.statusCode, second.body).toBe(200);
  const next = second.json<{ mission_id: string; created: boolean }>();
  expect(next.created).toBe(true);
  expect(next.mission_id).not.toBe(original);
  expect(missions.get(next.mission_id, ownerId)?.goal).toBe(changed);
  const same = await submit({ ...update, stock: "sku-0;2\nsku-1;3" });
  expect(same.json()).toMatchObject({ mission_id: next.mission_id, created: false });
  f.advance(86401000);
  expect((await submit()).statusCode).toBe(409);
  expect(missions.list(ownerId)).toHaveLength(2);
});

it.each([2, 3])(
  "rolls the whole order mission back when saving version %i fails",
  async (version) => {
    const { f, missions, submit } = await missionFixture();
    f.db.sqlite.exec(`CREATE TEMP TRIGGER fail_plan BEFORE UPDATE ON main.stars_missions
    WHEN NEW.version = ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture interrupted plan'); END`);
    try {
      const failed = await submit();
      expect(failed.statusCode, failed.body).toBe(503);
      expect(failed.body).not.toContain("fixture interrupted plan");
      expect(missions.list(ownerId)).toHaveLength(0);
      expect((await submit({ action: "lookup" })).json()).toMatchObject({
        created: false,
        mission_id: null
      });
    } finally {
      f.db.sqlite.exec("DROP TRIGGER temp.fail_plan");
    }
    const retried = await submit();
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json()).toMatchObject({ created: true, team_scope: f.projectId });
    expect(missions.list(ownerId)).toMatchObject([{ version: 3, stage: "working" }]);
  }
);

async function automationFixture(bytes = file()) {
  const { f, app, base, admin, auth, missions } = await apiFixture();
  onTestFinished(async () => {
    await app.close();
    f.db.close();
  });
  const feed = f.create();
  const feedUrl = base + "/" + feed.feed_id;
  const revision = { revision: 1, draft_sha256: draft.draft_sha256 };
  const configure = (
    patch: Record<string, unknown> = {},
    headers: Record<string, string> = admin
  ) =>
    app.inject({
      method: "POST",
      url: feedUrl + "/stars-automation",
      headers,
      payload: { ...revision, enabled: true, expected_version: 0, ...patch }
    });
  const inspect = async () => {
    const response = await app.inject({ url: base + "?revision=1", headers: admin });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain(feed.secret);
    return response.json<ReturnType<typeof f.inspect>>();
  };
  const signed = headers(feed, bytes);
  const deliver = (payload = signed.payload) =>
    app.inject({
      method: "POST",
      url: "/api/v1/integrations/order-events/" + feed.feed_id,
      headers: signed.headers,
      payload
    });
  const order = parseOrder(bytes);
  const goal = orderWorkBrief(order, reviewStock(order, ""));
  const prepare = (fileId: string) =>
    app.inject({
      method: "POST",
      url: feedUrl + "/files/" + fileId + "/stars",
      headers: admin,
      payload: {
        ...revision,
        action: "prepare",
        file_sha256: checksum(bytes),
        reviewed_brief_sha256: checksum(Buffer.from(goal ?? "")),
        stock: ""
      }
    });
  return { f, admin, auth, missions, feed, configure, inspect, deliver, prepare, goal, signed };
}

it("requires explicit MFA owner consent for the current feed, draft and automation version", async () => {
  const { f, admin, auth, feed, configure, inspect, deliver, missions } = await automationFixture();
  const off = { enabled: false, version: 0 };
  expect((await inspect()).feed?.stars_automation).toEqual(off);
  expect((await configure({}, {})).statusCode).toBe(401);
  expect(
    (await configure({}, { ...admin, authorization: auth("owner-b", "multi_factor") })).statusCode
  ).toBe(404);
  expect(
    (await configure({}, { ...admin, authorization: auth(ownerId, "single_factor") })).statusCode
  ).toBe(403);
  expect((await configure({}, { ...admin, origin: "https://other.example.com" })).statusCode).toBe(
    403
  );
  expect(
    (await configure({}, { ...admin, "x-kosmora-integration-consent": "no" })).statusCode
  ).toBe(403);
  for (const patch of [{ execute: true }, { enabled: "true" }, { expected_version: -1 }])
    expect((await configure(patch)).statusCode).toBe(400);
  for (const patch of [{ revision: 2 }, { draft_sha256: "0".repeat(64) }])
    expect((await configure(patch)).statusCode).toBe(409);
  expect((await inspect()).feed?.stars_automation).toEqual(off);

  const first = await configure();
  expect(first.statusCode, first.body).toBe(200);
  expect(first.headers["cache-control"]).toContain("no-store");
  expect(first.json()).toEqual({ enabled: true, version: 1 });
  expect((await configure({ enabled: false })).statusCode).toBe(409);
  expect((await inspect()).feed?.stars_automation).toEqual(first.json());
  f.inbox.revoke(f.scope, "shop", feed.feed_id);
  const replacement = f.create();
  expect((await configure()).statusCode).toBe(404);
  expect((await deliver()).statusCode).toBe(401);
  expect((await inspect()).feed).toMatchObject({
    feed_id: replacement.feed_id,
    stars_automation: off
  });
  expect(missions.list(ownerId)).toHaveLength(0);
});

it("does not backfill an order delivered after opt-out when consent is restored", async () => {
  const { configure, inspect, deliver, missions } = await automationFixture();
  expect((await configure()).statusCode).toBe(200);
  const off = await configure({ enabled: false, expected_version: 1 });
  expect(off.statusCode, off.body).toBe(200);
  expect(off.json()).toEqual({ enabled: false, version: 2 });
  expect((await deliver()).json()).toMatchObject({ state: "ready", duplicate: false });
  expect((await configure({ expected_version: 2 })).statusCode).toBe(200);
  expect((await deliver()).json()).toMatchObject({ state: "ready", duplicate: true });
  const item = (await inspect()).files[0]!;
  expect(item.stars_mission_id).toBeNull();
  expect(item.stars_fallback).toBeNull();
  expect(missions.list(ownerId)).toHaveLength(0);
});

it("creates one inactive Stars plan for a verified order and reuses it on manual review with unknown stock", async () => {
  const { f, configure, inspect, deliver, signed, prepare, goal, missions } =
    await automationFixture();
  expect((await configure()).statusCode).toBe(200);
  expect((await deliver(signed.payload + " ")).statusCode).toBe(401);
  expect((await inspect()).files).toEqual([]);
  expect(missions.list(ownerId)).toHaveLength(0);

  const replies = await Promise.all([deliver(), deliver()]);
  expect(replies.map((r) => r.json<{ duplicate: boolean }>().duplicate).sort()).toEqual([
    false,
    true
  ]);
  const item = (await inspect()).files[0]!;
  expect(item.state).toBe("ready");
  expect(item.stars_mission_id).toMatch(/^mission-order-[a-f0-9]{64}$/u);
  expect(item.stars_fallback).toBeNull();
  for (const reply of replies) {
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.body).not.toMatch(/stars|mission|fallback|sku-0/iu);
  }
  const [saved] = missions.list(ownerId);
  expect(goal).toBeTypeOf("string");
  expect(saved).toMatchObject({
    id: item.stars_mission_id,
    team_scope: f.projectId,
    goal,
    order_origin: "signed_feed",
    order_review: { order_id: "A42", unknown: 2, shortages: 0, total_kopecks: 692 },
    team_binding: { project_id: f.projectId, activated: false },
    brief: { input_versions: [checksum(file()), checksum(Buffer.from(goal!))] },
    version: 3
  });
  expect(saved).not.toHaveProperty("execution");
  expect(saved).not.toHaveProperty("execution_status");
  expect((await prepare(item.file_id)).json()).toMatchObject({
    created: false,
    mission_id: item.stars_mission_id
  });
  expect(missions.list(ownerId)).toEqual([saved]);
});

it.each(["too_long", "unavailable"] as const)(
  "keeps the signed file and no partial mission on Stars fallback %s",
  async (reason) => {
    const bytes = reason === "too_long" ? file(88) : file();
    const { f, configure, inspect, deliver, feed, missions, prepare } =
      await automationFixture(bytes);
    expect((await configure()).statusCode).toBe(200);
    if (reason === "unavailable")
      f.db.sqlite.exec(
        "CREATE TEMP TRIGGER fail_plan BEFORE UPDATE ON main.stars_missions WHEN NEW.version = 3 BEGIN SELECT RAISE(ABORT, 'fixture interrupted plan'); END"
      );
    const reply = await deliver();
    if (reason === "unavailable") f.db.sqlite.exec("DROP TRIGGER temp.fail_plan");
    expect(reply.statusCode, reply.body).toBe(200);
    expect(reply.json()).toMatchObject({ state: "ready", duplicate: false });
    expect(reply.body).not.toMatch(
      /stars|mission|fallback|too_long|unavailable|fixture interrupted plan/iu
    );
    expect((await deliver()).json()).toMatchObject({ state: "ready", duplicate: true });
    const item = (await inspect()).files[0]!;
    expect(item).toMatchObject({ state: "ready", stars_fallback: reason });
    expect(item.stars_mission_id).toBeNull();
    expect(
      Buffer.from(f.inbox.download(f.scope, "shop", feed.feed_id, item.file_id).file.payload)
    ).toEqual(bytes);
    expect(missions.list(ownerId)).toHaveLength(0);
    if (reason === "unavailable") {
      expect((await prepare(item.file_id)).json()).toMatchObject({ created: true });
      expect(missions.list(ownerId)).toMatchObject([{ version: 3 }]);
    }
  }
);

it("remembers which signed uploads started under uninterrupted consent across a SQLite restart", async () => {
  const root = mkdtempSync(join(tmpdir(), "kosmora-orders-"));
  const filename = join(root, "automation.sqlite"),
    key = randomBytes(32);
  let f = await fixture(filename, key);
  try {
    const feed = f.create();
    const configure = (enabled: boolean, expected_version: number) =>
      f.inbox.setStarsAutomation(f.scope, "shop", feed.feed_id, {
        revision: 1,
        draft_sha256: draft.draft_sha256,
        enabled,
        expected_version
      });
    const send = (id: number, offset = 0) => {
      // Whitespace makes the upload span two chunks while its actual brief still fits.
      const bytes = Buffer.concat([
        Buffer.from(
          file()
            .toString()
            .replace("A42", "A" + id)
        ),
        Buffer.alloc(orderChunk, 32)
      ]);
      const part = headers(feed, bytes, offset, { delivery_id: "dld_" + String(id).repeat(24) });
      return f.inbox.receive(
        feed.feed_id,
        Buffer.from(part.payload),
        part.auth,
        new StarsMissionStore(f.db.sqlite)
      );
    };
    expect(send(1).state).toBe("receiving");
    configure(true, 0);
    expect(send(2).state).toBe("receiving");
    configure(false, 1);
    configure(true, 2);
    expect(send(3).state).toBe("receiving");
    expect(new StarsMissionStore(f.db.sqlite).list(ownerId)).toHaveLength(0);
    f.db.close();
    f = await fixture(filename, key, f.projectId);
    expect(f.inspect().feed?.stars_automation).toEqual({ enabled: true, version: 3 });
    const missions = new StarsMissionStore(f.db.sqlite);
    for (const id of [1, 2]) {
      expect(send(id).duplicate).toBe(true);
      expect(send(id, orderChunk).state).toBe("ready");
      expect(missions.list(ownerId)).toHaveLength(0);
    }
    expect(send(3, orderChunk).state).toBe("ready");
    expect(send(3, orderChunk).duplicate).toBe(true);
    expect(missions.list(ownerId)).toMatchObject([{ order_review: { order_id: "A3" } }]);
    expect(f.inspect().files.find((item) => item.order_id === "A3")?.stars_mission_id).toBe(
      missions.list(ownerId)[0]!.id
    );
  } finally {
    f.db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(["stopped", "expired"] as const)(
  "allows consent withdrawal but refuses new automation on a %s feed",
  async (state) => {
    const { f, configure } = await automationFixture();
    expect((await configure()).statusCode).toBe(200);
    if (state === "stopped") f.stop.activateProject(f.projectId, "test only", ownerId, ownerId);
    else f.advance(86401000);
    const off = await configure({ enabled: false, expected_version: 1 });
    expect(off.statusCode, off.body).toBe(200);
    expect(off.json()).toEqual({ enabled: false, version: 2 });
    expect((await configure({ expected_version: 2 })).statusCode).toBe(409);
  }
);
