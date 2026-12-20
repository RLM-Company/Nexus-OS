import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import {
  IdentityStore,
  ProjectStore,
  openDatabase,
  runMigrations
} from "../packages/db/dist/index.js";
import { checkProviderConnection } from "./provider-connection-check.mjs";
import { runLiveAcceptance } from "./live-ai-work-acceptance.mjs";
import { runChatCancellation } from "./i02-chat-cancellation.mjs";
import { runStarsPreflight } from "./i03-stars-preflight.mjs";
import { releaseBatchReadiness } from "./release-batch-readiness.mjs";

const check = (condition, code) => {
  if (!condition) throw new Error(code);
};

async function main() {
  const env = process.env;
  const mode = env.ACCEPTANCE_MODE;
  const sha = env.GITHUB_SHA;
  const releaseBatch = mode === "release-batch";
  const starsLive = mode === "stars-live" || releaseBatch;
  check(env.GITHUB_ACTIONS === "true", "RUNNER_REQUIRED");
  check(env.GITHUB_RUN_ATTEMPT === "1", "NO_PAID_RERUN");
  check(env.GITHUB_REF === "refs/heads/integration/kosmora-1.0-acceptance", "BRANCH_REQUIRED");
  check(/^[a-f0-9]{40}$/.test(sha ?? ""), "CANDIDATE_SHA_REQUIRED");
  check(
    execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() === sha,
    "SHA_MISMATCH"
  );
  check(
    [
      "preflight",
      "chat-work",
      "work-only",
      "cancellation",
      "stars-preflight",
      "stars-live",
      "release-batch"
    ].includes(mode),
    "SCENARIO_REQUIRED"
  );
  check(/^\d+$/.test(env.GITHUB_RUN_ID ?? ""), "RUN_ID_REQUIRED");
  check(env.RUNNER_TEMP, "RUNNER_TEMP_REQUIRED");
  check(env.MODEL_PROVIDER === "openai-compatible", "PROTOCOL_REQUIRED");
  check(env.MODEL_PROVIDER_ID === "cheapvibecode", "PROVIDER_REQUIRED");
  check(env.MODEL_BASE_URL === "https://ru.cheapvibecode.ru/v1", "APPROVED_ORIGIN_REQUIRED");
  check(env.MODEL_NAME === "gpt-6-luna", "VERIFIED_MODEL_REQUIRED");
  check(env.MODEL_API_KEY, "CREDENTIAL_REQUIRED");
  check(env.RUNTIME_EMERGENCY_STOP === "false", "STOP_ACTIVE");
  check(env.MODEL_FALLBACK_TO_MOCK === "false", "MOCK_FALLBACK_FORBIDDEN");
  check(env.MODEL_MAX_ATTEMPTS_PER_ROUTE === "1", "RETRY_FORBIDDEN");

  const evidence = join(env.RUNNER_TEMP, "kosmora-live-evidence");
  mkdirSync(evidence, { mode: 0o700 });
  const temp = mkdtempSync(join(env.RUNNER_TEMP, "kosmora-isolated-"));
  const metadata = {
    candidate_sha: sha,
    approval_ref: "actions-" + env.GITHUB_RUN_ID,
    scenario: mode,
    provider: env.MODEL_PROVIDER_ID,
    model: env.MODEL_NAME,
    max_model_requests:
      mode === "chat-work"
        ? 5
        : mode === "work-only"
          ? 3
          : mode === "cancellation"
            ? 1
            : starsLive
              ? 6
              : 0,
    max_output_tokens_per_request: 1200,
    environment: "disposable GitHub Actions runner",
    authentication: "synthetic local identity/session; not external login",
    pricing: "unknown; no monetary reconciliation asserted",
    registry_limits: "test policy caps, not provider maximum specifications",
    streaming_evidence: "prior provider smoke run 48817516060",
    ok: false,
    ...(releaseBatch ? { stars_result: "not_started" } : {})
  };
  const save = () =>
    writeFileSync(join(evidence, "metadata.json"), JSON.stringify(metadata, null, 2), {
      mode: 0o600
    });
  save();
  let api;
  try {
    const discovery = await checkProviderConnection({
      ...env,
      COSMORA_ALLOW_PAID_CONNECTION_TEST: ""
    });
    check(discovery.model_available && discovery.token_balance > 0, "DISCOVERY_BLOCKED");
    metadata.catalog_count = discovery.catalog_count;
    const verifiedAt = new Date();
    const registry = {
      schema_version: 1,
      registry_version: "i02-luna-" + env.GITHUB_RUN_ID,
      generated_at: verifiedAt.toISOString(),
      entries: [
        {
          provider_id: env.MODEL_PROVIDER_ID,
          model_id: env.MODEL_NAME,
          aliases: ["manager", env.MODEL_NAME],
          protocol: env.MODEL_PROVIDER,
          status: "active",
          roles: ["manager", "assistant", "analyst", "critic"],
          task_types: [
            "project_chat",
            "chat_response",
            "manager_work_plan",
            "manager_work_draft",
            "manager_work_review"
          ],
          capabilities: {
            streaming: true,
            structured_output: false,
            tool_calling: false,
            vision: false
          },
          context_window_tokens: 32000,
          max_output_tokens: 1200,
          quality_tier: 1,
          latency_tier: 1,
          pricing: null,
          privacy: {
            confidential_compatible: false,
            training_usage: "unknown",
            retention: "unknown"
          },
          source: {
            kind: "authorized_discovery",
            verified_at: verifiedAt.toISOString(),
            valid_until: new Date(verifiedAt.getTime() + 3600000).toISOString(),
            reference: env.MODEL_BASE_URL + "/models"
          }
        }
      ]
    };
    const registryPath = join(temp, "registry.json");
    writeFileSync(registryPath, JSON.stringify(registry), { mode: 0o600 });
    const databaseUrl = "file:" + join(temp, "cosmora.db");
    const db = openDatabase(databaseUrl);
    let token;
    let collaboratorToken;
    let starsProject;
    const collaborator = "isolated-acceptance-collaborator";
    try {
      await runMigrations(db);
      const identity = new IdentityStore(db.sqlite);
      const owner = "isolated-acceptance-owner";
      identity.registerActor(owner, owner, "owner");
      token = identity.issueSession({
        ownerId: owner,
        actorId: owner,
        assurance: "single_factor",
        ttlMs: 1200000
      }).token;
      if (mode === "stars-preflight" || starsLive) {
        // A draft project cannot own a WorkDAG. Seed an active synthetic project
        // without admitting a chat run or changing the production API contract.
        starsProject = randomUUID();
        new ProjectStore(db.sqlite).createEmptyProject(
          starsProject,
          "Synthetic STARS preflight",
          owner,
          "ACTIVE"
        );
        identity.registerActor(collaborator, collaborator, "owner");
        collaboratorToken = identity.issueSession({
          ownerId: collaborator,
          actorId: collaborator,
          assurance: "single_factor",
          ttlMs: 1200000
        }).token;
      }
    } finally {
      db.close();
    }
    const probe = createServer();
    probe.listen(0, "127.0.0.1");
    await once(probe, "listening");
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const origin = "http://127.0.0.1:" + port;
    api = spawn(process.execPath, ["apps/api/dist/server.js"], {
      env: {
        ...env,
        NODE_ENV: "production",
        API_HOST: "127.0.0.1",
        API_PORT: String(port),
        DATABASE_URL: databaseUrl,
        MODEL_REGISTRY_PATH: registryPath,
        MODEL_ADDITIONAL_ROUTES: "[]",
        MODEL_FALLBACK_PROVIDERS: "",
        MANAGER_MAX_OUTPUT_TOKENS: "1200",
        KOSMORA_MEDIA_DIR: join(temp, "media"),
        KOSMORA_MEDIA_PAID_ENABLED: "false",
        KOSMORA_MEDIA_OPENAI_API_KEY: ""
      },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let startupError = "";
    api.stderr.on("data", (chunk) => {
      startupError = (startupError + String(chunk)).slice(-16000);
    });
    let ready = false;
    for (let i = 0; i < 120 && api.exitCode === null; i++) {
      try {
        ready = (await fetch(origin + "/api/v1/health", { signal: AbortSignal.timeout(1000) })).ok;
        if (ready) break;
      } catch {
        // Wait only for local server startup, never retry a provider request.
      }
      await delay(250);
    }
    if (!ready) {
      const field = startupError.match(/Invalid server configuration: \/([A-Z_]+)/)?.[1];
      metadata.startup_error = field ? "INVALID_CONFIGURATION_" + field : "LOCAL_API_NOT_READY";
      metadata.api_exit_code = api.exitCode;
      throw new Error(metadata.startup_error);
    }
    check((await fetch(origin + "/api/v1/projects")).status === 401, "AUTH_BOUNDARY_REQUIRED");
    const inspect = async (route) => {
      const response = await fetch(origin + route, {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        signal: AbortSignal.timeout(10000)
      });
      check(response.ok, "PREFLIGHT_HTTP_FAILURE");
      return response.json();
    };
    const runtime = await inspect("/api/v1/model-runtime");
    check(
      runtime.provider === env.MODEL_PROVIDER_ID &&
        runtime.model === env.MODEL_NAME &&
        runtime.credential_configured === true &&
        runtime.fallback_to_mock === false &&
        runtime.max_attempts_per_route === 1 &&
        runtime.max_output_tokens === 1200,
      "LIVE_RUNTIME_MISMATCH"
    );
    const operations = await inspect("/api/v1/operations/status");
    check(operations.process_stop === null, "STOP_ACTIVE");
    const privacy = await inspect("/api/v1/personal-settings/privacy");
    check(privacy.ready && privacy.lifecycle === "active", "OWNER_NOT_READY");
    metadata.preflight_ok = true;
    if (releaseBatch) {
      const readiness = await releaseBatchReadiness(inspect);
      writeFileSync(join(evidence, "release-readiness.json"), JSON.stringify(readiness, null, 2), {
        mode: 0o600
      });
    }
    if (mode === "preflight") {
      metadata.ok = true;
      return;
    }
    if (mode === "stars-preflight" || starsLive) {
      if (releaseBatch) metadata.stars_result = "started_unconfirmed";
      await runStarsPreflight({
        origin,
        token,
        collaboratorToken,
        collaborator,
        evidence,
        project: starsProject,
        liveApproval: starsLive ? "RUN_SIX_BOUNDED_STARS_REQUESTS" : undefined
      });
      metadata.ok = true;
      if (releaseBatch) {
        metadata.stars_result = "passed";
        metadata.scope = "STARS live and local release contracts only";
      }
      return;
    }
    const runEnv = {
      COSMORA_API_ORIGIN: origin,
      COSMORA_OWNER_SESSION_TOKEN: token,
      COSMORA_ACCEPTANCE_DIR: join(evidence, "scenario"),
      COSMORA_CANDIDATE_SHA: sha,
      COSMORA_APPROVAL_REF: metadata.approval_ref
    };
    const result =
      mode === "chat-work" || mode === "work-only"
        ? await runLiveAcceptance({
            ...runEnv,
            ...(mode === "work-only"
              ? {
                  COSMORA_ACCEPTANCE_SCOPE: "work-only",
                  COSMORA_LIVE_ACCEPTANCE: "RUN_THREE_BOUNDED_WORK_REQUESTS"
                }
              : { COSMORA_LIVE_ACCEPTANCE: "RUN_FIVE_BOUNDED_MODEL_REQUESTS" })
          })
        : await runChatCancellation({
            ...runEnv,
            COSMORA_CHAT_CANCEL_ACCEPTANCE: "RUN_ONE_BOUNDED_CHAT_CANCELLATION"
          });
    metadata.ok = result.ok === true;
    metadata.scenario_error =
      typeof result.error === "string" && /^[A-Z0-9_]{1,120}$/.test(result.error)
        ? result.error
        : null;
    check(metadata.ok, metadata.scenario_error ?? "SCENARIO_FAILED");
  } finally {
    if (api && api.exitCode === null) {
      api.kill("SIGTERM");
      await Promise.race([once(api, "exit"), delay(3000)]);
      if (api.exitCode === null) api.kill("SIGKILL");
    }
    rmSync(temp, { recursive: true, force: true });
    save();
  }
}

try {
  await main();
  console.log("Isolated live acceptance completed.");
} catch (error) {
  console.error(
    error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)
      ? error.message
      : "ISOLATED_ACCEPTANCE_FAILED"
  );
  process.exitCode = 1;
}
