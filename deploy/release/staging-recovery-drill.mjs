import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  restoreContinuityBackup,
  verifyContinuityBackup
} from "../alpha/continuity-backup.mjs";

const sha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const commitSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const hashFile = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

/** Exercise a byte-verified continuity bundle in a NEW disposable directory.
 * All writers of the source must have stopped before its capture; transport
 * and restore must use protected custody. Does not boot an application or
 * attest to the physical independence of the host.
 */
export async function rehearseStagingRecovery({
  bundle,
  scratchParent,
  expectedManifestSha256,
  commit
}) {
  if (
    typeof bundle !== "string" ||
    !isAbsolute(bundle) ||
    typeof scratchParent !== "string" ||
    !isAbsolute(scratchParent) ||
    !sha(expectedManifestSha256) ||
    !commitSha(commit)
  )
    throw Error("RECOVERY_DRILL_INPUT_INVALID");
  if (!lstatSync(scratchParent).isDirectory()) throw Error("RECOVERY_DRILL_PARENT_INVALID");
  const parent = realpathSync(scratchParent);
  const started = Date.now();
  const timer = performance.now();
  const source = await verifyContinuityBackup(bundle, expectedManifestSha256);
  let restored;
  try {
    restored = await restoreContinuityBackup({
      bundle,
      parent,
      expectedManifestSha256
    });
    if ((await hashFile(restored.databasePath)) !== source.sqlite.sha256)
      throw Error("RECOVERY_DRILL_DATABASE_MISMATCH");
    const uri = pathToFileURL(restored.databasePath);
    uri.searchParams.set("immutable", "1");
    const db = new DatabaseSync(uri.href, { readOnly: true });
    try {
      const integrity = db.prepare("PRAGMA integrity_check").all();
      if (integrity.length !== 1 || integrity[0].integrity_check !== "ok")
        throw Error("RECOVERY_DRILL_INTEGRITY_FAILED");
      if (db.prepare("PRAGMA foreign_key_check").get())
        throw Error("RECOVERY_DRILL_FOREIGN_KEYS_FAILED");
    } finally {
      db.close();
    }
    const restoredReceipt = JSON.parse(
      readFileSync(resolve(restored.directory, "restore-complete.json"), "utf8")
    );
    if (
      restoredReceipt.manifest_sha256 !== expectedManifestSha256 ||
      restoredReceipt.independently_pinned !== true ||
      restoredReceipt.production_promotion_authorized !== false
    )
      throw Error("RECOVERY_DRILL_RESTORE_RECEIPT_INVALID");
    const after = await verifyContinuityBackup(bundle, expectedManifestSha256);
    if (after.sqlite.sha256 !== source.sqlite.sha256) throw Error("RECOVERY_DRILL_SOURCE_CHANGED");
    return {
      format: "kosmora.staging-recovery-drill.v1",
      commit,
      manifest_sha256: expectedManifestSha256,
      database_sha256: source.sqlite.sha256,
      snapshot_created_at: source.manifest.created_at,
      checked_at: new Date().toISOString(),
      started_at: new Date(started).toISOString(),
      elapsed_ms: Math.ceil(performance.now() - timer),
      artifact_files: source.manifest.artifacts.filter((entry) => entry.type === "file").length,
      integrity_verified: true,
      foreign_keys_verified: true,
      artifacts_verified: true,
      source_reverified: true,
      application_boot_verified: false,
      physical_offhost_independence_verified: false,
      production_promotion_authorized: false
    };
  } finally {
    if (restored) {
      // Only remove the directory returned by this invocation of the canonical
      // restore helper. Never remove the bundle or the caller's parent.
      const output = resolve(restored.directory);
      if (dirname(output) !== parent || !basename(output).startsWith("kosmora-restore-"))
        throw Error("RECOVERY_DRILL_CLEANUP_PATH_INVALID");
      rmSync(output, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [bundle, scratchParent, expectedManifestSha256, commit, ...extra] = process.argv.slice(2);
    if (extra.length) throw Error("RECOVERY_DRILL_INPUT_INVALID");
    const result = await rehearseStagingRecovery({
      bundle,
      scratchParent,
      expectedManifestSha256,
      commit
    });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    process.stderr.write(
      (/^RECOVERY_DRILL_[A-Z0-9_]+$/u.test(code) ? code : "RECOVERY_DRILL_FAILED") + "\n"
    );
    process.exitCode = 1;
  }
}
