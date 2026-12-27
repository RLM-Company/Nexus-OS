import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadServerConfig } from "@cosmora/config";
import {
  openDatabase,
  ProjectStore,
  IdentityStore,
  runMigrations,
  EmergencyStopStore
} from "@cosmora/db";
import { expect, it } from "vitest";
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
  const db = openDatabase(filename);
  await runMigrations(db);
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
it("runs the real API routes with authenticated owners and an anonymous signed shop, isolated from other routes", async () => {
  const f = await fixture();
  const config = loadServerConfig({ NODE_ENV: "test" });
  const identities = new IdentityStore(f.db.sqlite);
  identities.registerActor(ownerId, ownerId, "owner");
  identities.registerActor("owner-b", "owner-b", "owner");
  const auth = (owner: string, assurance: "multi_factor" | "single_factor") =>
    "Bearer " +
    identities.issueSession({ ownerId: owner, actorId: owner, assurance, ttlMs: 120000 }).token;
  const authorization = auth(ownerId, "multi_factor");
  const app = buildApp({
    config,
    database: f.db,
    projectStore: f.projects,
    identityStore: identities,
    emergencyStopStore: f.stop,
    identityResolver: new BearerSessionIdentityResolver(identities),
    customConnectorStore: f.drafts,
    orderInbox: f.inbox
  });
  try {
    const base = "/api/v1/projects/" + f.projectId + "/integrations/custom/shop/order-inbox";
    const admin = {
      authorization,
      origin: new URL(config.webOrigin).origin,
      "x-kosmora-integration-consent": "explicit"
    };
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
