import type { PrivacyAdapter } from "../account-settings/privacy/coordinator.js";
import type { ServiceAccounts } from "./oauth-runtime.js";
export function serviceAccountsPrivacy(accounts: ServiceAccounts): PrivacyAdapter {
  const db = accounts.store.db;
  return {
    id: "service-accounts",
    async quiesce(owner, epoch) {
      if (
        !db
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND epoch=? AND state IN ('quiescing','deleting')"
          )
          .get(owner, epoch)
      )
        throw Error("OWNER_DATA_FENCED");
      await accounts.quiesce(owner);
      return { drained: true, fence_epoch: epoch };
    },
    resume(owner) {
      accounts.resume(owner);
    },
    export(owner) {
      return Promise.resolve({
        records: {
          connections: db
            .prepare(
              "SELECT project_id,service,revision,status,chat_enabled,updated_at FROM kosmora_service_accounts WHERE owner_id=? ORDER BY project_id,service"
            )
            .all(owner),
          write_operations: db
            .prepare(
              `SELECT id,project_id,service,request_id,argument_version,arguments_json,
                status,reason,provider_acknowledged,inbox_id,created_at,updated_at
                FROM kosmora_service_write_operations WHERE owner_id=? ORDER BY created_at,id`
            )
            .all(owner),
          credentials: [{ state: "excluded" }],
          work_meetings: db
            .prepare(
              "SELECT id,project_id,status,created_at,task_id,opened_at,sealed FROM kosmora_work_mail_meetings WHERE owner_id=? ORDER BY created_at,id"
            )
            .all(owner)
            .map(({ sealed, ...row }) => ({
              ...row,
              meeting: accounts.store
                .meeting({ ownerId: owner, projectId: row.project_id as string }, row.id as string)
                .open(sealed as string)
            }))
        },
        originals: [],
        complete: true
      });
    },
    readBinary() {
      return Promise.resolve(null);
    },
    delete(owner, epoch) {
      if (
        !db
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND epoch=? AND state='deleting'"
          )
          .get(owner, epoch)
      )
        throw Error("OWNER_DATA_FENCED");
      return Promise.resolve({
        deleted_records:
          Number(
            db.prepare("DELETE FROM kosmora_work_mail_meetings WHERE owner_id=?").run(owner).changes
          ) +
          Number(
            db.prepare("DELETE FROM kosmora_service_accounts WHERE owner_id=?").run(owner).changes
          )
      });
    }
  };
}
