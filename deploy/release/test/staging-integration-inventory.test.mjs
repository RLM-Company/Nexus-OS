import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { inspectStagingIntegrations } from "../staging-integration-inventory.mjs";

const commit = "a".repeat(40);
const env = {
  KOSMORA_STAGING_INVENTORY: "READ_ONLY_ISOLATED_TARGET",
  COSMORA_CANDIDATE_SHA: commit,
  KOSMORA_STAGING_API_ORIGIN: "http://127.0.0.1:3100",
  KOSMORA_STAGING_OWNER_TOKEN: "synthetic-token"
};
const fixture = () => ({
  "/api/v1/health": { status: "ok", database: "ok" },
  "/api/v1/operations/status": {
    process_stop: { active: true, reason: "private-fixture-reason" },
    active_runs: 0
  },
  "/api/v1/personal-settings/privacy": { ready: true, lifecycle: "active" },
  "/api/v1/model-runtime": {
    mode: "external",
    provider: "example",
    model: "example-model",
    credential_configured: true,
    fallback_to_mock: false,
    max_attempts_per_route: 1,
    max_output_tokens: 1000
  },
  "/api/v1/personal-settings/usage/quota": {
    counted_tokens: 0,
    remaining_tokens: 2000,
    monetary_ceiling_enforced: true,
    monetary_admission: {
      enabled: true,
      currency: "RUB",
      owner_admitted_micros: 0,
      owner_remaining_micros: 10000,
      run_limit_micros: 1000,
      current_rates: 1,
      currency_conflict: false
    }
  },
  "/api/v1/media/capabilities": {
    capabilities: {
      image_generation: { ready: true, key: "private-fixture-key" },
      speech: { ready: false },
      transcription: { ready: true }
    }
  },
  "/api/v1/research/status": { available: true, model_usage: "accounted_gateway" },
  "/api/v1/integrations/custom-readiness": {
    format: "kosmora.custom-connector-readiness.v1",
    wiring: {
      draft_library: true,
      ai_builder: false,
      proposal_modes: true,
      http: true,
      oauth: true,
      mcp: false,
      catalog: false
    },
    external_execution_requires_confirmation: true,
    network_dispatched: false,
    live_verified: false
  },
  "/api/v1/integrations/status": {
    project_id: "private-fixture-id",
    connectors: [
      { id: "github", transport_wired: true },
      { id: "google-drive", transport_wired: false }
    ]
  }
});

const setup = () => {
  const values = fixture();
  const calls = [];
  const request = async (url, opts) => {
    const parsed = new URL(url);
    assert.equal(parsed.origin, env.KOSMORA_STAGING_API_ORIGIN);
    assert.equal(opts.method, "GET");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.headers.Authorization, "Bearer synthetic-token");
    assert.equal(opts.body, undefined);
    assert.ok(Object.hasOwn(values, parsed.pathname));
    calls.push(parsed.pathname);
    return Response.json(values[parsed.pathname]);
  };
  return { values, calls, request };
};

test("inventory reads only local status and distinguishes advertised readiness from live evidence", async () => {
  const { request, calls } = setup();
  const report = await inspectStagingIntegrations({ env, request });
  assert.equal(report.candidate_commit_operator_asserted, commit);
  assert.equal(report.local_status_requests, 11);
  assert.equal(calls.length, 11);
  assert.equal(report.budget_prerequisites_observed, true);
  assert.equal(report.services.text.status, "advertised_not_live_verified");
  assert.equal(report.services.images.status, "advertised_not_live_verified");
  assert.equal(report.services.speech.status, "not_advertised_ready");
  assert.equal(report.services.github.catalog_transport_wired, true);
  assert.equal(report.services.google_drive.catalog_transport_wired, false);
  assert.equal(report.services.github.external_acceptance_verified, false);
  assert.equal(report.custom_connector_wiring.http, true);
  assert.equal(report.custom_connector_wiring.mcp, false);
  assert.equal(report.custom_connector_live_verified, false);
  assert.equal(report.live_execution_authorized, false);
  assert.equal(report.exact_route_prices_verified, false);
  assert.equal(report.generation_requests_dispatched_by_inventory, 0);
  assert.ok(!JSON.stringify(report).includes("private-fixture"));
  assert.ok(!JSON.stringify(report).includes("synthetic-token"));
});

test("refuses public origins, credentials in URL and absent consent before any request", async () => {
  const { request, calls } = setup();
  for (const origin of [
    "https://example.com:443",
    "http://localhost:3100",
    "http://user:pass@127.0.0.1:3100",
    "http://127.0.0.1:3100/other",
    "http://127.0.0.1:3100/?test=1"
  ]) {
    await assert.rejects(
      inspectStagingIntegrations({ env: { ...env, KOSMORA_STAGING_API_ORIGIN: origin }, request }),
      /INTEGRATION_LOOPBACK_ORIGIN_REQUIRED/u
    );
  }
  await assert.rejects(
    inspectStagingIntegrations({ env: { ...env, KOSMORA_STAGING_INVENTORY: "" }, request }),
    /INTEGRATION_INVENTORY_OPT_IN_REQUIRED/u
  );
  assert.equal(calls.length, 0);
});

test("refuses nonquiescent process, inactive owner, or already used test quota", async () => {
  const { values, request } = setup();
  values["/api/v1/operations/status"].process_stop = null;
  await assert.rejects(
    inspectStagingIntegrations({ env, request }),
    /INTEGRATION_PROCESS_NOT_QUIESCENT/u
  );
  values["/api/v1/operations/status"] = { process_stop: { active: true }, active_runs: 0 };
  values["/api/v1/personal-settings/privacy"].lifecycle = "deleting";
  await assert.rejects(
    inspectStagingIntegrations({ env, request }),
    /INTEGRATION_TEST_OWNER_NOT_ACTIVE/u
  );
  values["/api/v1/personal-settings/privacy"].lifecycle = "active";
  values["/api/v1/personal-settings/usage/quota"].counted_tokens = 1;
  await assert.rejects(
    inspectStagingIntegrations({ env, request }),
    /INTEGRATION_FRESH_TEST_OWNER_REQUIRED/u
  );
});

test("unconfigured monetary policy and mock route never become live authorization", async () => {
  const { values, request } = setup();
  Object.assign(values["/api/v1/model-runtime"], { mode: "mock", provider: "mock", model: "mock" });
  Object.assign(values["/api/v1/personal-settings/usage/quota"], {
    monetary_ceiling_enforced: false,
    monetary_admission: { enabled: false },
    remaining_tokens: null
  });
  const result = await inspectStagingIntegrations({ env, request });
  assert.equal(result.budget_prerequisites_observed, false);
  assert.equal(result.quota.remaining_micros, null);
  assert.equal(result.services.text.status, "not_advertised_ready");
  assert.equal(result.live_execution_authorized, false);
});

test("detects changed quota or released stop during inventory", async () => {
  const { values, request } = setup();
  const changing = async (url, opts) => {
    const response = await request(url, opts);
    if (url.endsWith("/api/v1/personal-settings/usage/quota"))
      values["/api/v1/personal-settings/usage/quota"].counted_tokens++;
    return response;
  };
  await assert.rejects(
    inspectStagingIntegrations({ env, request: changing }),
    /INTEGRATION_QUOTA_CHANGED_DURING_OBSERVATION/u
  );
  values["/api/v1/personal-settings/usage/quota"].counted_tokens = 0;
  await assert.rejects(
    inspectStagingIntegrations({
      env,
      request: async (url, opts) => {
        const response = await request(url, opts);
        if (url.endsWith("/api/v1/integrations/status"))
          values["/api/v1/operations/status"].process_stop = null;
        return response;
      }
    }),
    /INTEGRATION_PROCESS_NOT_QUIESCENT/u
  );
});

test("rejects malformed, unauthorized, oversized and redirecting responses", async () => {
  const { values, request } = setup();
  delete values["/api/v1/model-runtime"].max_attempts_per_route;
  await assert.rejects(
    inspectStagingIntegrations({ env, request }),
    /INTEGRATION_INVENTORY_SCHEMA_INVALID/u
  );
  await assert.rejects(
    inspectStagingIntegrations({
      env,
      request: async () => new Response("private", { status: 401 })
    }),
    /INTEGRATION_STATUS_UNAVAILABLE/u
  );
  await assert.rejects(
    inspectStagingIntegrations({ env, request: async () => new Response("x".repeat(262145)) }),
    /INTEGRATION_RESPONSE_TOO_LARGE/u
  );
  await assert.rejects(
    inspectStagingIntegrations({ env, request: async () => new Response(null, { status: 302 }) }),
    /INTEGRATION_STATUS_UNAVAILABLE/u
  );
});

test("actual loopback HTTP accepts only GET status routes and never follows a redirect", async (t) => {
  const values = fixture();
  const calls = [];
  let redirect = false;
  const server = createServer((req, res) => {
    calls.push(req.url);
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, "Bearer synthetic-token");
    if (redirect) {
      res.writeHead(302, { location: "/must-not-follow" });
      return res.end();
    }
    assert.ok(Object.hasOwn(values, req.url));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(values[req.url]));
  });
  await new Promise((ok, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", ok);
  });
  t.after(() => new Promise((ok) => server.close(ok)));
  const local = { ...env, KOSMORA_STAGING_API_ORIGIN: "http://127.0.0.1:" + server.address().port };
  const report = await inspectStagingIntegrations({ env: local });
  assert.equal(report.local_status_requests, 11);
  redirect = true;
  await assert.rejects(inspectStagingIntegrations({ env: local }));
  assert.equal(calls.length, 12);
  assert.ok(!calls.includes("/must-not-follow"));
});

test("rejects contradictory custom connector readiness and does not echo private metadata", async () => {
  const { values, request } = setup();
  const readiness = values["/api/v1/integrations/custom-readiness"];
  readiness.wiring.private = "private-fixture-metadata";
  const report = await inspectStagingIntegrations({ env, request });
  assert.ok(!JSON.stringify(report).includes("private-fixture-metadata"));
  readiness.wiring.http = false;
  await assert.rejects(
    inspectStagingIntegrations({ env, request }),
    /INTEGRATION_INVENTORY_SCHEMA_INVALID/u
  );
  readiness.wiring.http = true;
  readiness.live_verified = true;
  await assert.rejects(
    inspectStagingIntegrations({ env, request }),
    /INTEGRATION_INVENTORY_SCHEMA_INVALID/u
  );
});
