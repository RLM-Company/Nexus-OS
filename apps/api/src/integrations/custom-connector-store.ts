import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { connectorImportError } from "./custom-connector-compatibility.js";
import {
  compileCustomConnectorDraft,
  type CustomConnectorDraftInput
} from "./custom-connector-draft.js";

export type CustomConnectorDraft = ReturnType<typeof compileCustomConnectorDraft>;
export type CustomScope = { ownerId: string; projectId: string };
type Head = {
  connector_id: string;
  revision: number;
  state: "draft" | "revoked";
  updated_at: string;
};
type Revision = { revision: number; draft_sha256: string; draft_json: string; created_at: string };
const connectorPattern = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const checkRevision = (value: number, allowZero = false) => {
  if (!Number.isSafeInteger(value) || value < (allowZero ? 0 : 1))
    throw Error("CUSTOM_REVISION_INVALID");
};

/** Draft revisions never grant execution or store raw uploaded documents.
 * All writes are synchronous under the durable project/owner lifecycle fence.
 */
export class CustomConnectorStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now = () => new Date().toISOString()
  ) {}

  assertScope(scope: CustomScope) {
    if (
      !this.db
        .prepare("SELECT 1 FROM projects WHERE id=? AND owner_id=?")
        .get(scope.projectId, scope.ownerId)
    )
      throw Error("CUSTOM_PROJECT_NOT_FOUND");
    if (
      this.db
        .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
        .get(scope.ownerId)
    )
      throw Error("CUSTOM_OWNER_FENCED");
  }

  private head(scope: CustomScope, id: string) {
    if (!connectorPattern.test(id)) throw Error("CUSTOM_DRAFT_INPUT_INVALID");
    return this.db
      .prepare(
        "SELECT connector_id,revision,state,updated_at FROM kosmora_custom_connector_heads WHERE owner_id=? AND project_id=? AND connector_id=?"
      )
      .get(scope.ownerId, scope.projectId, id) as Head | undefined;
  }

  private transaction<T>(scope: CustomScope, operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.assertScope(scope);
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  list(scope: CustomScope) {
    this.assertScope(scope);
    return this.db
      .prepare(
        "SELECT h.connector_id,h.revision,h.state,h.updated_at,r.draft_sha256 FROM kosmora_custom_connector_heads h JOIN kosmora_custom_connector_revisions r USING(owner_id,project_id,connector_id,revision) WHERE h.owner_id=? AND h.project_id=? ORDER BY h.connector_id"
      )
      .all(scope.ownerId, scope.projectId);
  }

  history(scope: CustomScope, id: string) {
    this.assertScope(scope);
    if (!this.head(scope, id)) throw Error("CUSTOM_CONNECTOR_NOT_FOUND");
    return this.db
      .prepare(
        "SELECT revision,draft_sha256,created_at FROM kosmora_custom_connector_revisions WHERE owner_id=? AND project_id=? AND connector_id=? ORDER BY revision DESC"
      )
      .all(scope.ownerId, scope.projectId, id);
  }

  read(scope: CustomScope, id: string, revision?: number) {
    this.assertScope(scope);
    const head = this.head(scope, id);
    if (!head) throw Error("CUSTOM_CONNECTOR_NOT_FOUND");
    const selected = revision ?? head.revision;
    checkRevision(selected);
    const row = this.db
      .prepare(
        "SELECT revision,draft_sha256,draft_json,created_at FROM kosmora_custom_connector_revisions WHERE owner_id=? AND project_id=? AND connector_id=? AND revision=?"
      )
      .get(scope.ownerId, scope.projectId, id, selected) as Revision | undefined;
    if (!row) throw Error("CUSTOM_CONNECTOR_NOT_FOUND");
    const draft = JSON.parse(row.draft_json) as CustomConnectorDraft;
    const { draft_sha256, ...unsigned } = draft;
    if (
      draft_sha256 !== row.draft_sha256 ||
      hash(JSON.stringify(unsigned)) !== draft_sha256 ||
      draft.connector_id !== id ||
      draft.execution_enabled !== false ||
      draft.transport_wired !== false ||
      draft.credentials_imported !== false
    )
      throw Error("CUSTOM_REVISION_INTEGRITY_FAILED");
    return {
      connector_id: id,
      revision: row.revision,
      state: head.state,
      created_at: row.created_at,
      draft
    };
  }

  save(
    scope: CustomScope,
    input: CustomConnectorDraftInput,
    expectedRevision: number,
    reviewedDigest: string
  ) {
    this.assertScope(scope);
    checkRevision(expectedRevision, true);
    const draft = compileCustomConnectorDraft(input);
    if (draft.draft_sha256 !== reviewedDigest) throw Error("CUSTOM_DRAFT_CHANGED");
    const importError = connectorImportError(draft);
    if (importError) throw Error(importError);
    const serialized = JSON.stringify(draft);
    const bytes = Buffer.byteLength(serialized);
    if (bytes > 256_000) throw Error("CUSTOM_DRAFT_SIZE_LIMIT");
    return this.transaction(scope, () => {
      const current = this.head(scope, input.connectorId);
      if ((current?.revision ?? 0) !== expectedRevision) throw Error("CUSTOM_REVISION_CONFLICT");
      if (current) {
        const previous = this.read(scope, input.connectorId);
        if (previous.draft.draft_sha256 === reviewedDigest && current.state === "draft")
          return previous;
      }
      const totals = this.db
        .prepare(
          "SELECT COUNT(*) n,COALESCE(SUM(length(CAST(draft_json AS BLOB))),0) bytes FROM kosmora_custom_connector_revisions WHERE owner_id=?"
        )
        .get(scope.ownerId) as { n: number; bytes: number };
      if (expectedRevision >= 16 || totals.n >= 128 || totals.bytes + bytes > 8 * 1024 * 1024)
        throw Error("CUSTOM_LIBRARY_LIMIT");
      if (!current) {
        const count = this.db
          .prepare("SELECT COUNT(*) n FROM kosmora_custom_connector_heads WHERE owner_id=?")
          .get(scope.ownerId) as { n: number };
        if (count.n >= 32) throw Error("CUSTOM_LIBRARY_LIMIT");
      }
      const revision = expectedRevision + 1;
      const at = this.now();
      this.db
        .prepare(
          "INSERT INTO kosmora_custom_connector_revisions(owner_id,project_id,connector_id,revision,draft_sha256,draft_json,created_at) VALUES(?,?,?,?,?,?,?)"
        )
        .run(
          scope.ownerId,
          scope.projectId,
          input.connectorId,
          revision,
          reviewedDigest,
          serialized,
          at
        );
      this.db
        .prepare(
          "INSERT INTO kosmora_custom_connector_heads(owner_id,project_id,connector_id,revision,state,updated_at) VALUES(?,?,?,?,'draft',?) ON CONFLICT(owner_id,project_id,connector_id) DO UPDATE SET revision=excluded.revision,state='draft',updated_at=excluded.updated_at"
        )
        .run(scope.ownerId, scope.projectId, input.connectorId, revision, at);
      return this.read(scope, input.connectorId);
    });
  }

  revoke(scope: CustomScope, id: string, expectedRevision: number) {
    checkRevision(expectedRevision);
    return this.transaction(scope, () => {
      const current = this.head(scope, id);
      if (!current) throw Error("CUSTOM_CONNECTOR_NOT_FOUND");
      if (current.revision !== expectedRevision) throw Error("CUSTOM_REVISION_CONFLICT");
      this.db
        .prepare(
          "UPDATE kosmora_custom_connector_heads SET state='revoked',updated_at=? WHERE owner_id=? AND project_id=? AND connector_id=?"
        )
        .run(this.now(), scope.ownerId, scope.projectId, id);
      return {
        connector_id: id,
        revision: expectedRevision,
        state: "revoked",
        execution_enabled: false
      };
    });
  }
}
