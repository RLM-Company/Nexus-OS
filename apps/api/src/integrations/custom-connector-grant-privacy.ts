import type { DatabaseSync } from "node:sqlite";
import type { PrivacyAdapter } from "../account-settings/privacy/coordinator.js";
import type { CustomConnectorExecution } from "./custom-connector-execution.js";
import type { CustomMcpExecution } from "./custom-connector-mcp-execution.js";
import type { CustomConnectorBuilder } from "./custom-connector-builder-service.js";

/** Mandatory even when external execution is disabled: old sealed grants
 * still belong to the owner and must participate in deletion/export. */
export function customConnectorGrantPrivacy(
  db: DatabaseSync,
  execution?: CustomConnectorExecution,
  mcp?: CustomMcpExecution,
  builder?: CustomConnectorBuilder
): PrivacyAdapter {
  const fence = (owner: string, epoch: number, deleting: boolean) => {
    if (
      !db
        .prepare(
          "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND epoch=? AND (state='deleting' OR (?=0 AND state='quiescing'))"
        )
        .get(owner, epoch, deleting ? 1 : 0)
    )
      throw Error("CUSTOM_OWNER_FENCED");
  };
  return {
    id: "custom-connector-grants",
    async quiesce(owner, epoch) {
      fence(owner, epoch, false);
      await Promise.all([execution?.quiesce(owner), mcp?.quiesce(owner), builder?.quiesce(owner)]);
      return { drained: true, fence_epoch: epoch };
    },
    export(owner) {
      return Promise.resolve({
        records: {
          grants: db
            .prepare(
              "SELECT project_id,connector_id,revision,generation,operation_ids_json,expires_at,max_calls,calls_admitted,created_at,credential_ciphertext IS NOT NULL AS credential_configured FROM kosmora_custom_connector_grants WHERE owner_id=? ORDER BY project_id,connector_id"
            )
            .all(owner),
          mcp_connections: db
            .prepare(
              "SELECT project_id,connector_id,endpoint,generation,revision,catalog_json,approved_json,expires_at,max_calls,calls_admitted,bearer_ciphertext IS NOT NULL AS credential_configured FROM kosmora_custom_mcp_connections WHERE owner_id=? ORDER BY project_id,connector_id"
            )
            .all(owner)
        },
        originals: [],
        complete: true
      });
    },
    delete(owner, epoch) {
      fence(owner, epoch, true);
      return Promise.resolve({
        deleted_records:
          Number(
            db.prepare("DELETE FROM kosmora_custom_connector_grants WHERE owner_id=?").run(owner)
              .changes
          ) +
          Number(
            db.prepare("DELETE FROM kosmora_custom_mcp_connections WHERE owner_id=?").run(owner)
              .changes
          )
      });
    }
  };
}
