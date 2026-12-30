import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import type { PrivacyAdapter } from "../account-settings/privacy/coordinator.js";
import type { CustomConnectorExecution } from "./custom-connector-execution.js";
import type { CustomMcpExecution } from "./custom-connector-mcp-execution.js";
import type { CustomConnectorBuilder } from "./custom-connector-builder-service.js";
import type { CustomConnectorOAuth } from "./custom-connector-oauth.js";

type OrderBinary = { file_id: string; state: string; payload: Uint8Array; sha256: string };
const orderFiles =
  "SELECT f.* FROM kosmora_order_files f JOIN kosmora_order_feeds g USING(feed_id) WHERE g.owner_id=?";
function original(row: OrderBinary) {
  const ready = row.state === "ready";
  const sha256 = createHash("sha256").update(row.payload).digest("hex");
  if (ready && row.sha256 !== sha256) throw Error("ORDER_CHECKSUM");
  return {
    id: row.file_id,
    filename: "order-" + row.file_id + (ready ? ".json" : ".part"),
    content_type: ready ? "application/json" : "application/octet-stream",
    size_bytes: row.payload.byteLength,
    sha256
  };
}

/** Mandatory even when external execution is disabled: old sealed grants
 * still belong to the owner and must participate in deletion/export. */
export function customConnectorGrantPrivacy(
  db: DatabaseSync,
  execution?: CustomConnectorExecution,
  mcp?: CustomMcpExecution,
  builder?: CustomConnectorBuilder,
  oauth?: CustomConnectorOAuth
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
      await Promise.all([
        execution?.quiesce(owner),
        mcp?.quiesce(owner),
        builder?.quiesce(owner),
        oauth?.quiesce(owner)
      ]);
      return { drained: true, fence_epoch: epoch };
    },
    export(owner) {
      const orders = db.prepare(orderFiles + " ORDER BY file_id").all(owner) as (OrderBinary &
        Record<string, unknown>)[];
      return Promise.resolve({
        records: {
          order_feeds: db
            .prepare(
              "SELECT feed_id,project_id,connector_id,revision,created_at,expires_at FROM kosmora_order_feeds WHERE owner_id=? ORDER BY feed_id"
            )
            .all(owner),
          order_files: orders.map((row) => ({
            file_id: row.file_id,
            feed_id: row.feed_id,
            delivery_id: row.delivery_id,
            sha256: row.sha256,
            size_bytes: row.size_bytes,
            state: row.state,
            received: row.received,
            order_id: row.order_id,
            line_count: row.line_count,
            total_kopecks: row.total_kopecks,
            updated_at: row.updated_at
          })),
          grants: db
            .prepare(
              "SELECT project_id,connector_id,revision,generation,operation_ids_json,expires_at,max_calls,calls_admitted,created_at,oauth_access_expires_at,oauth_refresh_state,oauth_refresh_remaining,credential_ciphertext IS NOT NULL AS credential_configured FROM kosmora_custom_connector_grants WHERE owner_id=? ORDER BY project_id,connector_id"
            )
            .all(owner),
          mcp_connections: db
            .prepare(
              "SELECT project_id,connector_id,endpoint,generation,revision,catalog_json,approved_json,expires_at,max_calls,calls_admitted,bearer_ciphertext IS NOT NULL AS credential_configured FROM kosmora_custom_mcp_connections WHERE owner_id=? ORDER BY project_id,connector_id"
            )
            .all(owner),
          mode_grants: db
            .prepare(
              "SELECT project_id,connector_id,mode,subject_id,revision,generation,operation_ids_json,expires_at FROM kosmora_custom_connector_mode_grants WHERE owner_id=? ORDER BY project_id,connector_id,mode"
            )
            .all(owner),
          mode_proposals: db
            .prepare(
              "SELECT g.project_id,g.connector_id,g.mode,g.subject_id,p.generation,p.proposal_id,p.operation_id,p.arguments_json,p.plan_sha256,p.created_at FROM kosmora_custom_connector_mode_proposals p JOIN kosmora_custom_connector_mode_grants g USING(generation) WHERE g.owner_id=? ORDER BY p.created_at"
            )
            .all(owner)
        },
        originals: orders.filter((row) => row.state !== "cancelled").map(original),
        complete: true
      });
    },
    readBinary(owner, id) {
      const file = db
        .prepare(orderFiles + " AND f.file_id=? AND f.state<>'cancelled'")
        .get(owner, id) as OrderBinary | undefined;
      return Promise.resolve(
        file
          ? { original: original(file), stream: Readable.from([Buffer.from(file.payload)]) }
          : null
      );
    },
    delete(owner, epoch) {
      fence(owner, epoch, true);
      const removedFeeds = db
        .prepare("DELETE FROM kosmora_order_feeds WHERE owner_id=?")
        .run(owner).changes;
      const modeGrants = db
        .prepare("DELETE FROM kosmora_custom_connector_mode_grants WHERE owner_id=?")
        .run(owner).changes;
      return Promise.resolve({
        deleted_records:
          Number(modeGrants) +
          Number(removedFeeds) +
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
