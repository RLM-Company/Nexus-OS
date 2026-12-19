import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectIncidents } from "../alpha/incident-check.mjs";

const sha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const commitSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;

const readPinnedReceipt = (file, anchor) => {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024)
    throw Error("RECOVERY_MONITOR_RECEIPT_INVALID");
  const bytes = readFileSync(file);
  if (bytes.length > 64 * 1024 || createHash("sha256").update(bytes).digest("hex") !== anchor)
    throw Error("RECOVERY_MONITOR_RECEIPT_INVALID");
  return JSON.parse(bytes.toString("utf8"));
};

/** One local observation only; no installed timer, alert transport, provider
 * request, production change or application identity attestation.
 */
export async function inspectStagingRecoveryHealth(
  {
    bundle,
    trustedManifestSha256,
    recoveryReceipt,
    trustedRecoveryReceiptSha256,
    commit,
    port = 3100,
    webPort = 3000,
    maxAgeMs = 86_400_000,
    maxDrillAgeMs = 86_400_000,
    maxDrillElapsedMs = 300_000
  },
  { now = Date.now, request = fetch, verify } = {}
) {
  const at = now();
  if (
    !commitSha(commit) ||
    !sha(trustedManifestSha256) ||
    !sha(trustedRecoveryReceiptSha256) ||
    !nonnegative(at) ||
    !positive(maxDrillAgeMs) ||
    !positive(maxDrillElapsedMs) ||
    !Number.isInteger(webPort) ||
    webPort < 1 ||
    webPort > 65535 ||
    webPort === port
  )
    throw Error("RECOVERY_MONITOR_INPUT_INVALID");

  const health = await inspectIncidents({
    bundle,
    trustedManifestSha256,
    port,
    webPort,
    maxAgeMs,
    now: () => at,
    request,
    ...(verify ? { verify } : {})
  });
  const alerts = [...health.alerts];
  let drillAgeMs = null;
  let drillElapsedMs = null;
  try {
    const receipt = readPinnedReceipt(recoveryReceipt, trustedRecoveryReceiptSha256);
    const checked = Date.parse(receipt?.checked_at);
    const started = Date.parse(receipt?.started_at);
    const snapshot = Date.parse(receipt?.snapshot_created_at);
    if (
      receipt?.format !== "kosmora.staging-recovery-drill.v1" ||
      receipt.commit !== commit ||
      receipt.manifest_sha256 !== trustedManifestSha256 ||
      !sha(receipt.database_sha256) ||
      !nonnegative(receipt.elapsed_ms) ||
      !nonnegative(receipt.artifact_files) ||
      !Number.isFinite(checked) ||
      !Number.isFinite(started) ||
      !Number.isFinite(snapshot) ||
      snapshot > started ||
      started > checked ||
      checked > at ||
      (health.backup_age_ms !== null && snapshot !== at - health.backup_age_ms) ||
      receipt.integrity_verified !== true ||
      receipt.foreign_keys_verified !== true ||
      receipt.artifacts_verified !== true ||
      receipt.source_reverified !== true ||
      receipt.application_boot_verified !== false ||
      receipt.physical_offhost_independence_verified !== false ||
      receipt.production_promotion_authorized !== false
    )
      throw Error("RECOVERY_MONITOR_RECEIPT_INVALID");
    drillAgeMs = at - checked;
    drillElapsedMs = receipt.elapsed_ms;
    if (drillAgeMs > maxDrillAgeMs) alerts.push("RECOVERY_DRILL_STALE");
    if (drillElapsedMs > maxDrillElapsedMs) alerts.push("RECOVERY_DRILL_SLOW");
  } catch {
    alerts.push("RECOVERY_DRILL_UNVERIFIED");
  }

  try {
    const response = await request("http://127.0.0.1:" + webPort + "/api/v1/health", {
      signal: AbortSignal.timeout(4000),
      redirect: "error"
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw Error("proxy");
    }
    const value = await response.json();
    if (value.status !== "ok" || value.database !== "ok") throw Error("proxy");
  } catch {
    alerts.push("WEB_PROXY_UNHEALTHY");
  }
  return {
    format: "kosmora.staging-recovery-monitor.v1",
    candidate_commit: commit,
    checked_at: health.checked_at,
    backup_age_ms: health.backup_age_ms,
    recovery_drill_age_ms: drillAgeMs,
    recovery_drill_elapsed_ms: drillElapsedMs,
    alerts,
    healthy: alerts.length === 0,
    running_image_identity_verified: false,
    full_application_recovery_verified: false,
    physical_offhost_independence_verified: false,
    external_notification_sent: false,
    deployment_authorized: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw Error("RECOVERY_MONITOR_INPUT_INVALID");
    const result = await inspectStagingRecoveryHealth(
      JSON.parse(readFileSync(process.argv[2], "utf8"))
    );
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (!result.healthy) process.exitCode = 1;
  } catch {
    process.stderr.write("RECOVERY_MONITOR_CHECK_FAILED\n");
    process.exitCode = 1;
  }
}
