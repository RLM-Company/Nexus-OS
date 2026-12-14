import { openDatabase, runMigrations } from "@cosmora/db";
import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAccountRoutes } from "../src/account-settings/routes.js";
import { ownerIdentityPrompt } from "../src/account-settings/owner-identity.js";
import { AccountCorePrivacyAdapter } from "../src/account-settings/privacy/account-core-adapter.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import {
  AccountStore,
  PreferenceConflictError,
  QuotaExceededError
} from "../src/account-settings/account-store.js";

const dbs: ReturnType<typeof openDatabase>[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const db of dbs.splice(0)) db.close();
});
const fixture = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const store = new AccountStore(db.sqlite);
  store.migrate();
  const timestamp = "2026-10-10T00:00:00.000Z";
  db.sqlite
    .prepare("INSERT INTO general_chats(id,owner_id,title,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run("c1", "owner", "hello", timestamp, timestamp);
  db.sqlite
    .prepare("INSERT INTO general_chats(id,owner_id,title,created_at,updated_at) VALUES(?,?,?,?,?)")
    .run("c2", "other", "private", timestamp, timestamp);
  return store;
};
const preferenceUpdate = {
  expected_version: 0,
  relay_enabled: true,
  response_language: "ru" as const,
  optimize_for: "balanced" as const,
  preferred_provider: null,
  preferred_model: null,
  chat_style: "standard" as const,
  max_total_tokens: 1000
};
const routeFixture = async () => {
  const store = await fixture();
  const app = Fastify();
  apps.push(app);
  registerAccountRoutes(
    app,
    store,
    () => ({ ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: "owner", actor_id: "owner" }),
    { provider: "verified-provider", model: "verified-model", capabilities: { streaming: true } }
  );
  return { app, store };
};
describe("owner account settings", () => {
  it("stores communication settings independently, with owner isolation and version checks", async () => {
    const { app, store } = await routeFixture();
    const url = "/api/v1/personal-settings/communication";
    const payload = {
      expected_version: 0,
      adaptive: false,
      address: "formal",
      tone: "professional",
      emoji: "none",
      structure: "prose"
    };
    expect((await app.inject(url)).json()).toMatchObject({
      communication: { version: 0, adaptive: true, tone: "auto" }
    });
    const invalid = await app.inject({
      method: "PUT",
      url,
      payload: { ...payload, tone: "unknown" }
    });
    expect(invalid.statusCode).toBe(400);
    const saved = await app.inject({ method: "PUT", url, payload });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ communication: { version: 1, adaptive: false } });
    expect((await app.inject({ method: "PUT", url, payload })).statusCode).toBe(409);
    store.update("owner", preferenceUpdate);
    const reloaded = new AccountStore(store.sqlite);
    expect(reloaded.get("other").communication).toBeUndefined();
    const prompt = ownerIdentityPrompt(reloaded.get("owner"));
    expect(prompt).toContain("Автоматическая адаптация манеры общения отключена");
    expect(prompt).toContain("Обычно обращайся на «вы»");
    expect(prompt).toContain("профессиональный");
    expect(prompt).toContain("Не добавляй эмодзи");
    const privacy = new AccountCorePrivacyAdapter(store.sqlite, async () => {});
    expect((await privacy.export("owner")).records.communication_preferences).toHaveLength(1);
    expect((await privacy.export("other")).records.communication_preferences).toEqual([]);
    const at = new Date().toISOString();
    store.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('owner',1,'deleting','dialogue-fixture',?,?)"
      )
      .run(at, at);
    expect(
      (await app.inject({ method: "PUT", url, payload: { ...payload, expected_version: 1 } }))
        .statusCode
    ).toBe(409);
    await privacy.delete("owner", 1);
    expect(store.get("owner").communication).toBeUndefined();
  });

  it("upgrades the deployed profile schema twice without changing existing preferences", async () => {
    const store = await fixture();
    store.update("owner", { ...preferenceUpdate, chat_style: "detailed" });
    store.sqlite.exec(`
      ALTER TABLE kosmora_account_preferences DROP COLUMN display_name;
      ALTER TABLE kosmora_account_preferences DROP COLUMN user_gender;
      ALTER TABLE kosmora_account_preferences DROP COLUMN assistant_gender;
      ALTER TABLE kosmora_account_preferences DROP COLUMN task_decomposition;
    `);

    store.migrate();
    store.migrate();

    expect(store.get("owner")).toMatchObject({
      version: 1,
      chat_style: "detailed",
      display_name: "",
      user_gender: "masculine",
      assistant_gender: "neutral",
      task_decomposition: false
    });
    const updated = store.update("owner", {
      ...preferenceUpdate,
      expected_version: 1,
      display_name: "Александр",
      user_gender: "masculine",
      assistant_gender: "feminine"
    });
    expect(updated).toMatchObject({
      version: 2,
      display_name: "Александр",
      assistant_gender: "feminine"
    });
  });

  it("keeps the decomposition setting across reload and a legacy client update", async () => {
    const { app, store } = await routeFixture();
    const enabled = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings",
      payload: { ...preferenceUpdate, task_decomposition: true }
    });
    expect(enabled.statusCode, enabled.body).toBe(200);
    const stale = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings",
      payload: { ...preferenceUpdate, task_decomposition: false }
    });
    expect(stale.statusCode).toBe(409);
    store.update("owner", { ...preferenceUpdate, expected_version: 1 });
    const reload = await app.inject({ method: "GET", url: "/api/v1/personal-settings" });
    expect(
      reload.json<{ settings: { task_decomposition: boolean } }>().settings.task_decomposition
    ).toBe(true);
    expect(store.get("other").task_decomposition).toBe(false);
  });

  it("saves supported native reasoning independently of Relay and isolates owners", async () => {
    const store = await fixture();
    const app = Fastify();
    apps.push(app);
    registerAccountRoutes(
      app,
      store,
      () => ({ ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: "owner", actor_id: "owner" }),
      { provider: "fixture", model: "gpt-5.1", capabilities: { streaming: true } }
    );
    const saved = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings/reasoning",
      payload: { effort: "high" }
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(store.getReasoning("owner")).toBe("high");
    expect(store.getReasoning("other")).toBeNull();
    expect(store.get("owner").relay_enabled).toBe(false);
    store.update("owner", preferenceUpdate);
    expect(store.getReasoning("owner")).toBe("high");
    const settings = await app.inject({ method: "GET", url: "/api/v1/personal-settings" });
    expect(settings.json<{ reasoning: unknown }>().reasoning).toEqual({
      effort: "high",
      supported_efforts: ["low", "medium", "high"]
    });
    expect(
      (
        await app.inject({
          method: "PUT",
          url: "/api/v1/personal-settings/reasoning",
          payload: { effort: "ultra" }
        })
      ).statusCode
    ).toBe(400);
    const { app: unsupported } = await routeFixture();
    expect(
      (
        await unsupported.inject({
          method: "PUT",
          url: "/api/v1/personal-settings/reasoning",
          payload: { effort: "low" }
        })
      ).statusCode
    ).toBe(400);
  });
  it("accepts real HTTP updates with null model defaults without coercing them to strings", async () => {
    const { app, store } = await routeFixture();
    const response = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings",
      payload: { ...preferenceUpdate, max_total_tokens: null }
    });
    expect(response.statusCode).toBe(200);
    expect(store.get("owner")).toMatchObject({
      version: 1,
      relay_enabled: true,
      preferred_provider: null,
      preferred_model: null,
      max_total_tokens: null
    });
  });
  it("selects a verified route, then restores the default while preserving Relay and version checks", async () => {
    const { app, store } = await routeFixture();
    const selected = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings",
      payload: {
        ...preferenceUpdate,
        preferred_provider: "verified-provider",
        preferred_model: "verified-model"
      }
    });
    expect(selected.statusCode).toBe(200);
    const restored = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings",
      payload: { ...preferenceUpdate, expected_version: 1 }
    });
    expect(restored.statusCode).toBe(200);
    expect(store.get("owner")).toMatchObject({
      version: 2,
      preferred_provider: null,
      preferred_model: null,
      relay_enabled: true
    });
    const stale = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings",
      payload: preferenceUpdate
    });
    expect(stale.statusCode).toBe(409);
  });
  it("rejects unsupported models and incorrectly typed account settings without writing preferences", async () => {
    const { app, store } = await routeFixture();
    for (const payload of [
      { ...preferenceUpdate, preferred_provider: "unknown", preferred_model: "unknown" },
      { ...preferenceUpdate, preferred_provider: "verified-provider", preferred_model: null },
      { ...preferenceUpdate, preferred_provider: "", preferred_model: "" },
      { ...preferenceUpdate, relay_enabled: "true" },
      { ...preferenceUpdate, expected_version: "0" }
    ]) {
      const response = await app.inject({
        method: "PUT",
        url: "/api/v1/personal-settings",
        payload
      });
      expect(response.statusCode).toBe(400);
    }
    expect(store.get("owner").version).toBe(0);
  });
  it("clears a nullable chat override through HTTP rather than coercing null to false", async () => {
    const { app, store } = await routeFixture();
    store.update("owner", preferenceUpdate);
    store.setChatRelay("owner", "c1", false);
    const response = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings/chats/c1",
      payload: { relay_enabled: null }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ relay_enabled: true, override: null });
    expect(store.chatRelayOverride("owner", "c1")).toBeNull();
  });
  it("starts with relay off, persists and locks optimistic versions", async () => {
    const store = await fixture();
    expect(store.get("owner").relay_enabled).toBe(false);
    expect(store.update("owner", preferenceUpdate).version).toBe(1);
    expect(store.get("owner").relay_enabled).toBe(true);
    expect(() => store.update("owner", preferenceUpdate)).toThrow(PreferenceConflictError);
  });
  it("isolates chat preferences between owners", async () => {
    const store = await fixture();
    store.setChatRelay("owner", "c1", true);
    expect(store.getRelay("owner", "c1")).toBe(true);
    expect(() => store.setChatRelay("other", "c1", false)).toThrow();
  });
  it("atomically refuses reservations beyond the configured quota", async () => {
    const store = await fixture();
    store.update("owner", preferenceUpdate);
    const id = store.reserve("owner", "run-1", 0, 900, "to_en", "c1", "provider", "model");
    expect(() =>
      store.reserve("owner", "run-2", 0, 200, "to_en", "c1", "provider", "model")
    ).toThrow(QuotaExceededError);
    store.completeReservation(id, "to_en", 20, 10);
    expect(store.summary("owner").translation_tokens_or_upper_bound).toBe(30);
  });
  it("blocks direct deletion and keeps both owners' data", async () => {
    const store = await fixture();
    const confirm = store.createDeleteChallenge("owner");
    expect(() =>
      store.deleteData("owner", confirm.confirmation_token, "УДАЛИТЬ МОИ ДАННЫЕ")
    ).toThrow(/OwnerPrivacyCoordinator/);
    expect(
      store.sqlite.prepare("SELECT count(*) n FROM general_chats WHERE owner_id='owner'").get()
    ).toEqual({ n: 1 });
    expect(
      store.sqlite.prepare("SELECT count(*) n FROM general_chats WHERE owner_id='other'").get()
    ).toEqual({ n: 1 });
  });
});

it("enforces the operator ceiling even if the owner removes their own limit", async () => {
  const fixtureStore = await fixture();
  const store = new AccountStore(fixtureStore.sqlite, 100);
  store.update("owner", { ...preferenceUpdate, max_total_tokens: null });
  const first = store.reserve("owner", "run-1", 0, 60, "main", "c1", "fixture", "model");
  expect(store.quotaStatus("owner")).toMatchObject({
    effective_limit_tokens: 100,
    counted_tokens: 60,
    remaining_tokens: 40
  });
  expect(() => store.reserve("owner", "run-2", 0, 41, "main", "c1", "fixture", "model")).toThrow(
    QuotaExceededError
  );
  expect(store.reserve("owner", "run-1", 0, 60, "main", "c1", "fixture", "model")).toBe(first);
  expect(store.quotaStatus("other").remaining_tokens).toBe(100);
  store.update("owner", {
    ...preferenceUpdate,
    expected_version: 1,
    max_total_tokens: 50
  });
  expect(store.quotaStatus("owner").remaining_tokens).toBe(0);
});

it("returns a disabled tariff catalogue when no policy is configured", async () => {
  const { app } = await routeFixture();
  const response = await app.inject({ url: "/api/v1/personal-settings/plans" });
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toContain("no-store");
  expect(response.json()).toMatchObject({ configured: false, default_plan: null, plans: [] });
});

it("reports unconfigured plan lifecycle without inventing a cloud capability", async () => {
  const { app } = await routeFixture();
  const response = await app.inject({ url: "/api/v1/personal-settings/plans/lifecycle" });
  expect(response.statusCode).toBe(200);
  expect(response.headers["cache-control"]).toContain("no-store");
  expect(response.json()).toMatchObject({
    configured: false,
    active: null,
    scheduled: [],
    quota: { configured: false, notices: [] },
    cloud: { available: false, reason: "REMOTE_NODE_NOT_CONFIGURED" }
  });
});
