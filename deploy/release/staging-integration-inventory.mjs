import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROUTES = Object.freeze([
  "/api/v1/health",
  "/api/v1/operations/status",
  "/api/v1/personal-settings/privacy",
  "/api/v1/model-runtime",
  "/api/v1/personal-settings/usage/quota",
  "/api/v1/media/capabilities",
  "/api/v1/research/status",
  "/api/v1/integrations/status",
  "/api/v1/integrations/custom-readiness"
]);
const nonnegative = (n) => Number.isSafeInteger(n) && n >= 0;
const record = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const requireShape = (condition) => {
  if (!condition) throw Error("INTEGRATION_INVENTORY_SCHEMA_INVALID");
};

function configuration(env) {
  if (env.KOSMORA_STAGING_INVENTORY !== "READ_ONLY_ISOLATED_TARGET")
    throw Error("INTEGRATION_INVENTORY_OPT_IN_REQUIRED");
  const commit = env.COSMORA_CANDIDATE_SHA ?? "";
  if (!/^[a-f0-9]{40}$/u.test(commit)) throw Error("INTEGRATION_CANDIDATE_REQUIRED");
  const origin = new URL(env.KOSMORA_STAGING_API_ORIGIN ?? "");
  if (
    origin.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(origin.hostname) ||
    !origin.port ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash
  )
    throw Error("INTEGRATION_LOOPBACK_ORIGIN_REQUIRED");
  const token = env.KOSMORA_STAGING_OWNER_TOKEN;
  if (!token || token.length > 4096 || /[^\x21-\x7e]/u.test(token))
    throw Error("INTEGRATION_TEST_OWNER_TOKEN_REQUIRED");
  return { origin: origin.origin, commit, token };
}

async function boundedJson(response, signal) {
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw Error("INTEGRATION_STATUS_UNAVAILABLE");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.length;
      if (size > 256 * 1024) throw Error("INTEGRATION_RESPONSE_TOO_LARGE");
      chunks.push(value);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requireShape(record(value));
    return value;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const connectorWired = (catalog, id) =>
  catalog.connectors.some((item) => item.id === id && item.transport_wired === true);
const mediaReady = (capabilities, id) => capabilities[id]?.ready === true;
const next = (advertised, action) => ({
  status: advertised ? "advertised_not_live_verified" : "not_advertised_ready",
  next_operator_action: action,
  external_acceptance_verified: false
});

/** Read only local status routes while the process stop remains ACTIVE.
 * No external discovery, credential inspection, writes or live dispatch.
 * A local origin and operator-supplied SHA do not attest to actual host identity.
 */
export async function inspectStagingIntegrations({ env = process.env, request = fetch } = {}) {
  const { origin, token, commit } = configuration(env);
  let observations = 0;
  const get = async (path) => {
    if (!ROUTES.includes(path)) throw Error("INTEGRATION_ROUTE_REFUSED");
    const signal = AbortSignal.timeout(5000);
    observations++;
    const response = await request(origin + path, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      headers: { Authorization: "Bearer " + token, Accept: "application/json" },
      signal
    });
    return boundedJson(response, signal);
  };
  const requireStopped = (value) => {
    if (value.process_stop?.active !== true || value.active_runs !== 0)
      throw Error("INTEGRATION_PROCESS_NOT_QUIESCENT");
  };
  const readQuota = (value) => {
    requireShape(
      nonnegative(value.counted_tokens) &&
        (value.remaining_tokens === null || nonnegative(value.remaining_tokens)) &&
        typeof value.monetary_ceiling_enforced === "boolean" &&
        record(value.monetary_admission)
    );
    const monetary = value.monetary_admission;
    if (value.monetary_ceiling_enforced) {
      requireShape(
        monetary.enabled === true &&
          ["USD", "RUB"].includes(monetary.currency) &&
          nonnegative(monetary.owner_admitted_micros) &&
          nonnegative(monetary.owner_remaining_micros) &&
          nonnegative(monetary.run_limit_micros) &&
          nonnegative(monetary.current_rates) &&
          typeof monetary.currency_conflict === "boolean"
      );
    }
    return {
      counted_tokens: value.counted_tokens,
      remaining_tokens: value.remaining_tokens,
      monetary_ceiling_enforced: value.monetary_ceiling_enforced,
      currency: value.monetary_ceiling_enforced ? monetary.currency : null,
      admitted_micros: value.monetary_ceiling_enforced ? monetary.owner_admitted_micros : null,
      remaining_micros: value.monetary_ceiling_enforced ? monetary.owner_remaining_micros : null,
      run_limit_micros: value.monetary_ceiling_enforced ? monetary.run_limit_micros : null,
      current_rates: value.monetary_ceiling_enforced ? monetary.current_rates : null,
      currency_conflict: value.monetary_ceiling_enforced ? monetary.currency_conflict : null
    };
  };

  const health = await get(ROUTES[0]);
  if (health.status !== "ok" || health.database !== "ok")
    throw Error("INTEGRATION_RUNTIME_UNHEALTHY");
  requireStopped(await get(ROUTES[1]));
  const privacy = await get(ROUTES[2]);
  if (privacy.ready !== true || privacy.lifecycle !== "active")
    throw Error("INTEGRATION_TEST_OWNER_NOT_ACTIVE");
  const runtime = await get(ROUTES[3]);
  requireShape(
    typeof runtime.mode === "string" &&
      typeof runtime.provider === "string" &&
      typeof runtime.model === "string" &&
      typeof runtime.credential_configured === "boolean" &&
      typeof runtime.fallback_to_mock === "boolean" &&
      nonnegative(runtime.max_attempts_per_route) &&
      nonnegative(runtime.max_output_tokens)
  );
  const quota = readQuota(await get(ROUTES[4]));
  if (quota.counted_tokens !== 0 || (quota.admitted_micros ?? 0) !== 0)
    throw Error("INTEGRATION_FRESH_TEST_OWNER_REQUIRED");
  const media = await get(ROUTES[5]);
  const research = await get(ROUTES[6]);
  const catalog = await get(ROUTES[7]);
  const custom = await get(ROUTES[8]);
  requireShape(
    record(media.capabilities) &&
      typeof research.available === "boolean" &&
      typeof research.model_usage === "string" &&
      Array.isArray(catalog.connectors) &&
      catalog.connectors.length <= 256 &&
      catalog.connectors.every(
        (item) =>
          record(item) && typeof item.id === "string" && typeof item.transport_wired === "boolean"
      )
  );
  const wiringKeys = [
    "draft_library",
    "ai_builder",
    "proposal_modes",
    "http",
    "oauth",
    "mcp",
    "catalog"
  ];
  requireShape(
    custom.format === "kosmora.custom-connector-readiness.v1" &&
      record(custom.wiring) &&
      wiringKeys.every((key) => typeof custom.wiring[key] === "boolean") &&
      (!custom.wiring.oauth || custom.wiring.http) &&
      custom.external_execution_requires_confirmation === true &&
      custom.network_dispatched === false &&
      custom.live_verified === false
  );
  const finalQuota = readQuota(await get(ROUTES[4]));
  if (JSON.stringify(finalQuota) !== JSON.stringify(quota))
    throw Error("INTEGRATION_QUOTA_CHANGED_DURING_OBSERVATION");
  requireStopped(await get(ROUTES[1]));

  const budgetPrerequisites =
    quota.monetary_ceiling_enforced &&
    quota.currency_conflict === false &&
    quota.current_rates > 0 &&
    quota.remaining_micros > 0 &&
    quota.run_limit_micros > 0 &&
    quota.remaining_tokens !== null &&
    quota.remaining_tokens > 0;
  const externalText =
    runtime.mode !== "mock" &&
    !/mock|fixture|fake|stub/iu.test(runtime.provider) &&
    !/mock|fixture|fake|stub/iu.test(runtime.model) &&
    runtime.credential_configured &&
    runtime.fallback_to_mock === false &&
    runtime.max_attempts_per_route === 1 &&
    runtime.max_output_tokens > 0 &&
    runtime.max_output_tokens <= 2000;
  const manual = (action) => ({
    status: "separate_operator_evidence_required",
    next_operator_action: action,
    external_acceptance_verified: false
  });
  return {
    format: "kosmora.staging-integration-inventory.v2",
    candidate_commit_operator_asserted: commit,
    checked_at: new Date().toISOString(),
    local_status_requests: observations,
    process_stop_observed_before_and_after: true,
    fresh_owner_accounting_observed: true,
    quota,
    budget_prerequisites_observed: budgetPrerequisites,
    custom_connector_wiring: Object.fromEntries(wiringKeys.map((key) => [key, custom.wiring[key]])),
    custom_connector_live_verified: false,
    services: {
      text: next(externalText, "Verify exact route rate and approve one bounded live request"),
      images: next(
        mediaReady(media.capabilities, "image_generation"),
        "Verify media rate and one image roundtrip"
      ),
      speech: next(
        mediaReady(media.capabilities, "speech"),
        "Verify rate and one synthetic TTS operation"
      ),
      transcription: next(
        mediaReady(media.capabilities, "transcription"),
        "Verify rate and one synthetic WAV operation"
      ),
      search: next(research.available, "Approve separate SearxNG and verify public sources"),
      research_synthesis: next(
        research.available && research.model_usage === "accounted_gateway",
        "Verify citations and bounded synthesis spend"
      ),
      github: {
        ...manual("Authorize disposable repository and exact read scope; no PR before review"),
        catalog_transport_wired: connectorWired(catalog, "github")
      },
      google_drive: {
        ...manual("Authorize test file with drive.file and verify access revocation"),
        catalog_transport_wired: connectorWired(catalog, "google-drive")
      },
      mcp: manual(
        "Authorize project-scoped read-only test endpoint; verify handshake and revocation"
      ),
      email: manual("Configure isolated mail catcher and test addresses; no real delivery"),
      payments: manual("Configure test merchant and verify sandbox receipt and duplicate webhook"),
      jarvis: {
        status: "deferred",
        external_acceptance_verified: false
      }
    },
    generation_requests_dispatched_by_inventory: 0,
    external_status_requests_dispatched_by_inventory: 0,
    provider_invoice_reconciled: false,
    exact_route_prices_verified: false,
    running_image_identity_verified: false,
    deployment_authorized: false,
    live_execution_authorized: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await inspectStagingIntegrations();
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    process.stderr.write(
      (/^INTEGRATION_[A-Z0-9_]+$/u.test(code) ? code : "INTEGRATION_INVENTORY_FAILED") + "\n"
    );
    process.exitCode = 1;
  }
}
