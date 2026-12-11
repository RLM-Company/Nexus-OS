import { DatabaseSync } from "node:sqlite";
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { pathToFileURL } from "node:url";

/** Only run on a newly restored offline candidate. This is not authorization
 * to promote historical data or reconnect any external service. */
export function quarantineRecovery(directory) {
  const root = realpathSync(directory);
  if (!basename(root).startsWith("kosmora-restore-")) throw Error("RECOVERY_COPY_REQUIRED");
  const receiptPath = join(root, "restore-complete.json");
  const output = join(root, "quarantine-complete.json");
  const file = join(root, "cosmora.db");
  if (
    !lstatSync(receiptPath).isFile() ||
    !lstatSync(file).isFile() ||
    lstatSync(file).nlink !== 1 ||
    existsSync(output)
  )
    throw Error("RECOVERY_COPY_REQUIRED");
  const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
  if (receipt.independently_pinned !== true || receipt.production_promotion_authorized !== false)
    throw Error("RECOVERY_TRUST_ANCHOR_REQUIRED");
  const db = new DatabaseSync(file);
  const at = new Date().toISOString();
  try {
    db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE");
    if (db.prepare("PRAGMA foreign_key_check").all().length)
      throw Error("RECOVERY_FOREIGN_KEYS_INVALID");
    const revoked = db
      .prepare(
        "UPDATE identity_sessions SET status='revoked',revoked_at=?,revoked_by='system:recovery',revoke_reason='offline recovery quarantine' WHERE status='active'"
      )
      .run(at).changes;
    for (const table of [
      "auth_mfa_logins",
      "auth_mfa_enrollments",
      "auth_password_resets",
      "kosmora_data_delete_challenges"
    ])
      db.exec("DELETE FROM " + table);
    db.prepare(
      `INSERT INTO emergency_stops(scope_key,scope,project_id,active,reason,activated_at,activated_by,cleared_at,cleared_by)
       VALUES('process','process',NULL,1,'Recovery requires manual reconciliation',?,'system:recovery',NULL,NULL)
       ON CONFLICT(scope_key) DO UPDATE SET active=1,reason=excluded.reason,activated_at=excluded.activated_at,activated_by=excluded.activated_by,cleared_at=NULL,cleared_by=NULL`
    ).run(at);
    db.exec("COMMIT");
    const result = {
      version: 1,
      quarantined_at: at,
      revoked_sessions: Number(revoked),
      process_stop: true,
      external_services_authorized: false,
      production_promotion_authorized: false,
      requires_current_deletion_and_effect_reconciliation: true
    };
    writeFileSync(output, JSON.stringify(result, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4 || process.argv[2] !== "--offline")
    throw Error("Use recovery-quarantine.mjs --offline <fresh-pinned-restore-directory>");
  process.stdout.write(JSON.stringify(quarantineRecovery(process.argv[3])) + "\n");
}
