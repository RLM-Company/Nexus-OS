import { verifyContinuityBackup } from "./continuity-backup.mjs";
import { pathToFileURL } from "node:url";

/** Read-only local incident check. No provider or notification credential. */
export async function inspectIncidents({
  bundle,
  trustedManifestSha256,
  port = 3100,
  maxAgeMs = 86400000,
  now = Date.now,
  request = fetch,
  verify = verifyContinuityBackup
}) {
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isSafeInteger(maxAgeMs) ||
    maxAgeMs < 60000 ||
    !/^[a-f0-9]{64}$/u.test(trustedManifestSha256 ?? "")
  )
    throw Error("INCIDENT_CONFIG_INVALID");
  const alerts = [];
  let backupAgeMs = null;
  try {
    const backup = await verify(bundle, trustedManifestSha256);
    backupAgeMs = now() - Date.parse(backup.manifest.created_at);
    if (!Number.isFinite(backupAgeMs) || backupAgeMs < 0) throw Error("clock");
    if (backupAgeMs > maxAgeMs) alerts.push("BACKUP_STALE");
  } catch {
    backupAgeMs = null;
    alerts.push("BACKUP_UNVERIFIED");
  }
  try {
    const response = await request("http://127.0.0.1:" + port + "/api/v1/health", {
      signal: AbortSignal.timeout(4000),
      redirect: "error"
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("health");
    }
    const value = await response.json();
    if (value.status !== "ok" || value.database !== "ok") throw Error("health");
  } catch {
    alerts.push("API_UNHEALTHY");
  }
  return {
    checked_at: new Date(now()).toISOString(),
    healthy: alerts.length === 0,
    backup_age_ms: backupAgeMs,
    alerts,
    external_notification_sent: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [bundle, trustedManifestSha256] = process.argv.slice(2);
  const report = await inspectIncidents({ bundle, trustedManifestSha256 });
  process.stdout.write(JSON.stringify(report) + "\n");
  if (!report.healthy) process.exitCode = 1;
}
