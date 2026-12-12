import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const candidateSha = "8a9208495b90790548758f1ff2266f1d1a8f5012";
const origin = "https://ru.cheapvibecode.ru/v1";
const flags = [
  "IMAGE_KEY",
  "MEDIA_SHARED_KEY",
  "MEDIA_PAID_ENABLED",
  "ELEVENLABS_KEY",
  "SEARCH_ORIGIN",
  "GITHUB_KEY",
  "GITHUB_REPOSITORY",
  "GOOGLE_LOGIN",
  "GOOGLE_INTEGRATION",
  "MFA_KEY",
  "MAIL_CONFIG",
  "SPEND_POLICY",
  "ENTITLEMENT_POLICY",
  "PAY_OFFERS"
];

// No generation, no balance disclosure, no external writes. Presence is not
// readiness. Only the previously approved text provider receives its own key.
export async function collectInventory(env, discover, request = fetch) {
  const presence = Object.fromEntries(
    flags.map((name) => [name.toLowerCase(), env["PRESENT_" + name] === "true"])
  );
  const report = {
    format: "kosmora.final-live-inventory.v1",
    candidate_sha: candidateSha,
    scope: "GitHub runner settings only; not VPS configuration or OAuth authorization",
    presence,
    provider: { status: "configuration_missing", catalog_count: null, funded: null },
    generation_requests: 0,
    external_writes: false,
    production_deployed: false,
    live_acceptance_passed: false
  };
  if (
    env.MODEL_PROVIDER !== "openai-compatible" ||
    env.MODEL_PROVIDER_ID !== "cheapvibecode" ||
    env.MODEL_BASE_URL !== origin ||
    env.MODEL_NAME !== "gpt-6-luna" ||
    !env.MODEL_API_KEY?.trim()
  )
    return report;
  let requests = 0;
  try {
    const result = await discover(
      {
        MODEL_PROVIDER: env.MODEL_PROVIDER,
        MODEL_PROVIDER_ID: env.MODEL_PROVIDER_ID,
        MODEL_BASE_URL: origin,
        MODEL_NAME: env.MODEL_NAME,
        MODEL_API_KEY: env.MODEL_API_KEY,
        COSMORA_ALLOW_PAID_CONNECTION_TEST: ""
      },
      async (url, options) => {
        if (
          ![origin + "/models", origin + "/balance"].includes(String(url)) ||
          (options?.method ?? "GET") !== "GET" ||
          options?.body !== undefined ||
          options?.redirect !== "error" ||
          ++requests > 2
        )
          throw Error("INVENTORY_READ_ONLY_GUARD");
        return request(url, options);
      }
    );
    if (
      result.mode !== "discovery" ||
      result.model_available !== true ||
      result.generation_requests !== 0 ||
      !Number.isSafeInteger(result.catalog_count) ||
      result.catalog_count < 1 ||
      !Number.isFinite(result.token_balance) ||
      result.token_balance < 0 ||
      requests !== 2
    )
      throw Error("INVENTORY_DISCOVERY_INVALID");
    report.provider = {
      status: "catalog_verified",
      catalog_count: result.catalog_count,
      funded: result.token_balance > 0
    };
  } catch {
    report.provider.status = "discovery_failed";
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const env = process.env;
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
    env.GITHUB_RUN_ATTEMPT !== "1" ||
    env.GITHUB_REF !== "refs/heads/qa/final-live-inventory-20261212" ||
    env.CONFIRM_READ_ONLY !== "true" ||
    !env.RUNNER_TEMP
  )
    throw Error("INVENTORY_ADMISSION_REQUIRED");
  const candidate = resolve(process.argv[2] ?? "");
  if (
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: candidate, encoding: "utf8" }).trim() !==
    candidateSha
  )
    throw Error("INVENTORY_SHA_MISMATCH");
  const { checkProviderConnection } = await import(
    pathToFileURL(join(candidate, "scripts/provider-connection-check.mjs"))
  );
  const report = await collectInventory(env, checkProviderConnection);
  const out = join(env.RUNNER_TEMP, "final-live-inventory");
  mkdirSync(out, { mode: 0o700 });
  writeFileSync(join(out, "inventory.json"), JSON.stringify(report, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600
  });
  console.log("Read-only inventory recorded: " + report.provider.status);
}
