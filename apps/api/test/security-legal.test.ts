import { afterEach, expect, it } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import { EmergencyStopStore, IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { AccountStore } from "../src/account-settings/account-store.js";
import { buildApp } from "../src/app.js";
import { BearerSessionIdentityResolver } from "../src/identity.js";
import { parseLegalDocuments, parseSecurityAdmins } from "../src/security-legal-routes.js";

const dbs: ReturnType<typeof openDatabase>[] = [];
const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});
const config = loadServerConfig({ NODE_ENV: "test" });
const catalog = [
  { kind: "terms", version: "fixture-v1", text: "Synthetic terms, not approved for production" },
  { kind: "privacy_notice", version: "fixture-v1", text: "Synthetic privacy notice" }
];
const fixture = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const identity = new IdentityStore(db.sqlite);
  const issue = (owner: string, assurance: "single_factor" | "multi_factor") => {
    identity.registerActor(owner, owner, "owner");
    return identity.issueSession({ ownerId: owner, actorId: owner, assurance, ttlMs: 600000 })
      .token;
  };
  const admin = issue("admin-a", "multi_factor");
  const single = issue("admin-a", "single_factor");
  const other = issue("outside-b", "multi_factor");
  identity.registerActor("admin-a", "agent-c", "agent");
  const agent = identity.issueSession({
    ownerId: "admin-a",
    actorId: "agent-c",
    assurance: "multi_factor",
    ttlMs: 600000
  }).token;
  const documents = parseLegalDocuments(JSON.stringify(catalog));
  const stop = new EmergencyStopStore(db.sqlite);
  const accountStore = new AccountStore(db.sqlite);
  accountStore.migrate();
  const app = buildApp({
    config,
    database: db,
    accountStore,
    identityStore: identity,
    emergencyStopStore: stop,
    identityResolver: new BearerSessionIdentityResolver(identity),
    securityAdmins: parseSecurityAdmins(JSON.stringify(["admin-a"])),
    legalDocuments: documents
  });
  apps.push(app);
  const headers = (token: string) => ({
    authorization: "Bearer " + token,
    origin: config.webOrigin
  });
  return { db, identity, app, admin, single, other, agent, documents, stop, headers };
};

it("restricts aggregate security reporting to explicitly allowed MFA owners", async () => {
  const { app, admin, single, other, agent, headers, stop } = await fixture();
  const url = "/api/v1/security-admin/summary";
  expect((await app.inject(url)).statusCode).toBe(401);
  for (const token of [single, other, agent])
    expect((await app.inject({ url, headers: headers(token) })).statusCode).toBe(403);
  stop.activateProcess("Synthetic stop with private marker", "admin-a");
  const response = await app.inject({ url, headers: headers(admin) });
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toContain("no-store");
  expect(response.json()).toMatchObject({
    active_owners: 2,
    process_stop: true,
    backup_verified: null,
    external_alert_delivery_verified: false,
    mutation_enabled: false
  });
  for (const privateValue of [admin, other, "outside-b", "private marker", "token_hash"])
    expect(response.body).not.toContain(privateValue);
});

it("binds a voluntary acknowledgment to the authenticated owner and exact current text", async () => {
  const { db, app, admin, other, agent, documents, headers } = await fixture();
  const doc = documents[0]!;
  const payload = { kind: doc.kind, version: doc.version, sha256: doc.sha256, acknowledged: true };
  const post = (token: string, body: unknown = payload, origin = config.webOrigin) =>
    app.inject({
      method: "POST",
      url: "/api/v1/legal/acknowledge",
      headers: { ...headers(token), origin },
      payload: body as Record<string, unknown>
    });
  expect((await post(admin, payload, "https://foreign.example")).statusCode).toBe(403);
  expect((await post(agent)).statusCode).toBe(403);
  expect((await post(admin, { ...payload, sha256: "0".repeat(64) })).statusCode).toBe(409);
  expect((await post(admin, { ...payload, acknowledged: false })).statusCode).toBe(400);
  const first = await post(admin);
  expect(first.statusCode, first.body).toBe(200);
  expect((await post(admin)).json()).toEqual(first.json());
  const current = (token: string) =>
    app.inject({ url: "/api/v1/legal/current", headers: headers(token) });
  expect((await current(admin)).json()).toMatchObject({
    enforcement_enabled: false,
    documents: [{ acknowledged: true }, { acknowledged: false }]
  });
  expect((await current(other)).json()).toMatchObject({
    documents: [{ acknowledged: false }, { acknowledged: false }]
  });
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_legal_acknowledgments").get()?.n).toBe(
    1
  );
  expect(() => db.sqlite.prepare("DELETE FROM kosmora_legal_acknowledgments").run()).toThrow(
    "immutable"
  );
  expect(
    parseLegalDocuments(JSON.stringify([{ ...catalog[0], text: "Changed" }, catalog[1]]))[0]?.sha256
  ).not.toBe(doc.sha256);
});

it("keeps a bounded concurrent batch isolated and acknowledges only once per owner", async () => {
  const { db, app, admin, other, agent, documents, headers } = await fixture();
  const doc = documents[1]!;
  const payload = { kind: doc.kind, version: doc.version, sha256: doc.sha256, acknowledged: true };
  // In-process request concurrency, not production throughput or DDoS testing.
  for (let batch = 0; batch < 4; batch++) {
    const responses = await Promise.all(
      Array.from({ length: 16 }, (_, index) => {
        const token = [admin, other, agent, "invalid"][index % 4]!;
        return app.inject({
          method: "POST",
          url: "/api/v1/legal/acknowledge",
          headers: headers(token),
          payload
        });
      })
    );
    expect(responses.map((response) => response.statusCode)).toEqual(
      Array.from({ length: 16 }, (_, index) => [200, 200, 403, 401][index % 4])
    );
  }
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_legal_acknowledgments").get()?.n).toBe(
    2
  );
  expect(
    db.sqlite
      .prepare("SELECT owner_id FROM kosmora_legal_acknowledgments ORDER BY owner_id")
      .all()
      .map((row) => row.owner_id)
  ).toEqual(["admin-a", "outside-b"]);
});
