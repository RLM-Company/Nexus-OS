import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ModelRequest } from "@cosmora/contracts";
import { openDatabase, runMigrations } from "@cosmora/db";
import {
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  type ModelProviderAdapter,
  type ProviderStreamEvent
} from "@cosmora/model-gateway";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { AccountStore } from "../src/account-settings/account-store.js";
import { parseEntitlementPolicy } from "../src/account-settings/entitlements.js";
import { adaptProjectReasoningRequest } from "../src/account-settings/adaptive-reasoning.js";
import { RelayExecution } from "../src/account-settings/relay-execution.js";
import { registerAccountRoutes } from "../src/account-settings/routes.js";
import { parseMirageRoute, MirageUnavailable } from "../src/account-settings/mirage.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";

const provider = "test-creative";
const model = "fixture-v1";
const config = {
  modelProviderId: "primary",
  providerPool: {
    routes: [
      {
        providerId: provider,
        modelId: model,
        protocol: "openai-compatible" as const,
        baseUrl: "https://example.invalid",
        secretEnv: "MODEL_PROVIDER_KEY_FIXTURE",
        enabled: true
      }
    ],
    fallbackProviders: [],
    maxConcurrent: 1,
    requestsPerMinute: 4
  }
};
const settings = { enabled: true, provider, model, plans: ["test_plus"], maxOutputTokens: 500 };
const route = parseMirageRoute(JSON.stringify(settings), config);
const policy = (code: string, allow = true) =>
  parseEntitlementPolicy(
    JSON.stringify({
      default_plan: code,
      plans: [
        {
          code,
          version: 1,
          limits: [{ meter: "model_tokens", daily: 10000, monthly: 20000 }],
          ...(allow ? { routes: [{ provider, model, meter: "model_tokens" }] } : {})
        }
      ]
    })
  );
const selection = {
  model_profile: "mirage" as const,
  autonomy: 2,
  turbo: false,
  expected_version: 0
};
const owner = LOCAL_DEVELOPMENT_IDENTITY.owner_id;
const request: ModelRequest = {
  request_id: "request-1",
  project_id: "project-1",
  run_id: "run-1",
  agent_id: "manager",
  role: "manager",
  task_type: "project_chat",
  messages: [
    { role: "system", content: "System" },
    { role: "user", content: "Описание маяка" }
  ],
  constraints: { timeout_ms: 2000, max_output_tokens: 1200 },
  routing: {
    preferred_provider: "primary",
    preferred_model_alias: "original",
    fallback_allowed: true,
    required_features: ["streaming"],
    confidential: false,
    estimated_input_tokens: 100,
    max_cost: null,
    optimize_for: "balanced"
  },
  idempotency_key: "run-1"
};
function testGateway(calls: ModelRequest[]) {
  const adapter: ModelProviderAdapter = {
    id: provider,
    modelId: model,
    async *stream(value): AsyncGenerator<ProviderStreamEvent> {
      await Promise.resolve();
      calls.push(value);
      yield {
        type: "response.completed",
        provider,
        model,
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 4 }
      };
    }
  };
  return new ModelGateway(
    [adapter],
    new ModelRouter(
      new ModelRegistry({
        schema_version: 1,
        registry_version: "mirage-1",
        generated_at: "2026-08-24T00:00:00.000Z",
        entries: [
          {
            provider_id: provider,
            model_id: model,
            aliases: [],
            protocol: "openai-compatible",
            status: "active",
            roles: ["manager"],
            task_types: ["project_chat"],
            capabilities: {
              streaming: true,
              structured_output: false,
              tool_calling: false,
              vision: false
            },
            context_window_tokens: 20000,
            max_output_tokens: 2000,
            quality_tier: 1,
            latency_tier: 1,
            pricing: { currency: "USD", input_per_million_tokens: 0, output_per_million_tokens: 0 },
            privacy: { confidential_compatible: false, training_usage: "none", retention: "zero" },
            source: {
              kind: "authorized_discovery",
              verified_at: "2026-08-24T00:00:00.000Z",
              valid_until: "2099-08-24T00:00:00.000Z",
              reference: "synthetic test adapter"
            }
          }
        ]
      })
    )
  );
}
it("rejects unregistered, fallback and mock routes and accepts an explicit operator shutdown", () => {
  expect(parseMirageRoute(undefined, config)).toBeNull();
  expect(parseMirageRoute('{"enabled":false}', config)).toBeNull();
  for (const override of [
    { provider: "mock" },
    { model: "missing" },
    { maxOutputTokens: 0 },
    { plans: [] },
    { extra: true }
  ])
    expect(() => parseMirageRoute(JSON.stringify({ ...settings, ...override }), config)).toThrow(
      "INVALID_MIRAGE_ROUTE"
    );
  expect(() =>
    parseMirageRoute(JSON.stringify(settings), {
      ...config,
      providerPool: { ...config.providerPool, fallbackProviders: [provider] }
    })
  ).toThrow("INVALID_MIRAGE_ROUTE");
});
it("upgrades existing preferences without losing values or privacy triggers", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const sql = (name: string) =>
      readFileSync(
        new URL("../../../packages/db/migrations/" + name + ".sql", import.meta.url),
        "utf8"
      );
    db.exec("CREATE TABLE kosmora_owner_data_lifecycle(owner_id TEXT,state TEXT);");
    db.exec(sql("0052_execution_preferences"));
    db.exec(sql("0118_entitlements"));
    db.exec("INSERT INTO kosmora_execution_preferences VALUES ('account',7,'saturnus',4,1,'date')");
    db.exec(sql("0146_mirage_profile"));
    const store = new AccountStore(db);
    expect(store.getExecution("account")).toEqual({
      version: 7,
      model_profile: "saturnus",
      autonomy: 4,
      turbo: true
    });
    db.exec("INSERT INTO kosmora_owner_data_lifecycle VALUES ('account','deleting')");
    expect(() =>
      db.exec("UPDATE kosmora_execution_preferences SET model_profile='mirage'")
    ).toThrow("OWNER_DATA_FENCED");
  } finally {
    db.close();
  }
});
it("requires both operator and plan grants at selection and dispatch and never falls back", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const allowed = new AccountStore(db.sqlite, null, null, policy("test_plus"), route);
    const denied = new AccountStore(db.sqlite, null, null, policy("basic"), route);
    const disabled = new AccountStore(db.sqlite);
    registerAccountRoutes(app, denied, () => LOCAL_DEVELOPMENT_IDENTITY, {
      provider: "primary",
      model: "default",
      capabilities: {}
    });
    const put = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings/execution",
      payload: selection
    });
    expect(put.statusCode).toBe(403);
    expect(put.json()).toMatchObject({ error: { code: "MIRAGE_UNAVAILABLE" } });
    expect(() =>
      new AccountStore(db.sqlite, null, null, policy("test_plus", false), route).setExecution(
        owner,
        selection
      )
    ).toThrow(MirageUnavailable);
    expect(allowed.getExecution(owner).version).toBe(0);
    allowed.setExecution(owner, selection);
    const calls: ModelRequest[] = [];
    const gateway = testGateway(calls);
    for (const store of [denied, disabled]) {
      const relay = new RelayExecution(store, gateway);
      await expect(
        relay.prepare(owner, "chat", "run", request, new AbortController().signal)
      ).rejects.toThrow(MirageUnavailable);
    }
    expect(() => denied.reserve(owner, "run", 0, 70, "main", "chat", provider, model)).toThrow(
      MirageUnavailable
    );
    expect(calls).toEqual([]);
    expect(
      disabled.setExecution(owner, { ...selection, expected_version: 1, model_profile: "mars" })
        .model_profile
    ).toBe("mars");
  } finally {
    await app.close();
    db.close();
  }
});
it("pins the configured chat and project route through the gateway with separate quota statistics", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new AccountStore(db.sqlite, null, null, policy("test_plus"), route);
    registerAccountRoutes(app, store, () => LOCAL_DEVELOPMENT_IDENTITY, {
      provider: "primary",
      model: "default",
      capabilities: {}
    });
    const put = await app.inject({
      method: "PUT",
      url: "/api/v1/personal-settings/execution",
      payload: selection
    });
    expect(put.statusCode, put.body).toBe(200);
    const calls: ModelRequest[] = [];
    const gateway = testGateway(calls);
    const relay = new RelayExecution(store, gateway);
    const prepared = await relay.prepare(
      owner,
      "chat",
      "run",
      request,
      new AbortController().signal
    );
    expect(prepared.request.routing).toMatchObject({
      preferred_provider: provider,
      preferred_model_alias: model,
      fallback_allowed: false
    });
    expect(prepared.request.constraints.max_output_tokens).toBe(500);
    expect(request.routing.preferred_provider).toBe("primary");
    expect(adaptProjectReasoningRequest(request, undefined, owner, store, gateway).routing).toEqual(
      {
        ...request.routing,
        preferred_provider: provider,
        preferred_model_alias: model,
        fallback_allowed: false
      }
    );
    expect(() =>
      adaptProjectReasoningRequest(
        { ...request, routing: { ...request.routing, confidential: true } },
        undefined,
        owner,
        store,
        gateway
      )
    ).toThrow();
    expect(calls).toHaveLength(0);
    for await (const event of gateway.stream(prepared.request)) {
      if (event.type === "route.selected")
        store.reserve(
          owner,
          "run",
          event.route.attempt,
          700,
          "main",
          "chat",
          event.route.provider_id,
          event.route.model_id
        );
    }
    expect(calls).toHaveLength(1);
    expect(store.mirageUsage(owner)).toMatchObject({ admissions: 1, reserved_tokens: 700 });
    const translation = store.reserve(owner, "run", 0, 200, "to_en", "chat", provider, model);
    store.completeReservation(translation, "to_en", 14, 23);
    expect(store.mirageUsage(owner)).toMatchObject({
      admissions: 2,
      reserved_tokens: 900,
      verified: 1,
      verified_tokens: 37
    });
    expect(store.mirageUsage("other").admissions).toBe(0);
  } finally {
    await app.close();
    db.close();
  }
});
