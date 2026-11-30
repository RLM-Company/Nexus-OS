import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { DriveStorageError } from "./google-drive.js";
import type {
  GoogleMailCalendarGrant,
  GoogleServiceKind
} from "./google-mail-calendar-contract.js";
import type { GoogleServiceGrantCipher } from "./google-service-grant-cipher.js";

export type ServiceConnectionStatus = {
  service: GoogleServiceKind;
  connected: boolean;
  connection_id: string | null;
  updated_at: string | null;
};

/** Synchronous SQLite journal for the real Gmail/Calendar connections. No
 * startup DDL (migration 0084 owns the schema), no plaintext tokens, no
 * provider identifiers beyond the connection row. Disconnect tombstones the
 * grant and keeps the journal of performed operations.
 */
export class GoogleServiceStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly cipher?: GoogleServiceGrantCipher,
    private readonly now = () => new Date().toISOString()
  ) {}

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private owner(ownerId: string): void {
    if (!ownerId || ownerId.length > 128) throw new DriveStorageError("DRIVE_AUTH_REQUIRED");
  }

  private epoch(ownerId: string, expected?: number): number {
    this.owner(ownerId);
    const row = this.db
      .prepare("SELECT state,epoch FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(ownerId) as { state: string; epoch: number } | undefined;
    const epoch = row?.epoch ?? 0;
    if ((row && row.state !== "active") || (expected !== undefined && epoch !== expected))
      throw new DriveStorageError("OWNER_DATA_FENCED");
    return epoch;
  }

  /** Ensure the table exists (idempotent); production DDL lives in migration 0084. */
  ensureSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kosmora_service_connections (
        owner_id TEXT NOT NULL,
        service TEXT NOT NULL CHECK(service IN ('gmail','calendar')),
        connection_id TEXT,
        grant_ciphertext TEXT,
        grant_version INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (owner_id, service)
      );
      CREATE TABLE IF NOT EXISTS kosmora_service_operations (
        operation_id TEXT PRIMARY KEY NOT NULL,
        owner_id TEXT NOT NULL,
        service TEXT NOT NULL CHECK(service IN ('gmail','calendar')),
        client_request_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('reserved','completed','uncertain','failed')),
        result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(owner_id, service, client_request_id)
      );
      CREATE INDEX IF NOT EXISTS kosmora_service_operations_owner_idx
        ON kosmora_service_operations(owner_id, service, created_at);
    `);
  }

  status(ownerId: string, service: GoogleServiceKind): ServiceConnectionStatus {
    this.owner(ownerId);
    const row = this.db
      .prepare(
        "SELECT connection_id, grant_ciphertext, updated_at FROM kosmora_service_connections WHERE owner_id=? AND service=?"
      )
      .get(ownerId, service) as
      | { connection_id: string | null; grant_ciphertext: string | null; updated_at: string }
      | undefined;
    return {
      service,
      // Honest state: a tombstoned row without a grant is NOT connected.
      connected: Boolean(row?.connection_id) && Boolean(row?.grant_ciphertext),
      connection_id: row?.connection_id ?? null,
      updated_at: row?.updated_at ?? null
    };
  }

  /** Reserve a connection attempt; consume-once ticket pattern of Drive without a lease. */
  beginConnect(
    ownerId: string,
    service: GoogleServiceKind
  ): { connectionId: string; epoch: number } {
    this.epoch(ownerId);
    this.ensureSchema();
    const connectionId = randomUUID();
    this.db
      .prepare(
        "INSERT INTO kosmora_service_connections (owner_id,service,connection_id,grant_ciphertext,grant_version,updated_at) VALUES(?,?,?,NULL,0,?) ON CONFLICT(owner_id,service) DO UPDATE SET connection_id=excluded.connection_id, grant_ciphertext=NULL, grant_version=0, updated_at=excluded.updated_at"
      )
      .run(ownerId, service, connectionId, this.now());
    return { connectionId, epoch: this.epoch(ownerId) };
  }

  /** Seal and persist the grant; optimistic-concurrency on grant_version. */
  finishConnect(input: {
    ownerId: string;
    service: GoogleServiceKind;
    connectionId: string;
    grant: GoogleMailCalendarGrant;
  }): void {
    this.transaction(() => {
      this.epoch(input.ownerId);
      const row = this.db
        .prepare(
          "SELECT connection_id, grant_version FROM kosmora_service_connections WHERE owner_id=? AND service=?"
        )
        .get(input.ownerId, input.service) as
        { connection_id: string | null; grant_version: number } | undefined;
      if (!row || row.connection_id !== input.connectionId)
        throw new DriveStorageError("DRIVE_CONNECTION_CHANGED");
      const cipher = this.cipher;
      if (!cipher) throw new DriveStorageError("DRIVE_KEY_CONFIGURATION_REQUIRED");
      this.db
        .prepare(
          "UPDATE kosmora_service_connections SET grant_ciphertext=?, grant_version=grant_version+1, updated_at=? WHERE owner_id=? AND service=? AND connection_id=?"
        )
        .run(
          cipher.seal(input.ownerId, input.grant),
          this.now(),
          input.ownerId,
          input.service,
          input.connectionId
        );
    });
  }

  /** Server-only grant read; never serialize to HTTP or exports. */
  readGrant(ownerId: string, service: GoogleServiceKind): GoogleMailCalendarGrant | null {
    this.epoch(ownerId);
    const row = this.db
      .prepare(
        "SELECT connection_id, grant_ciphertext FROM kosmora_service_connections WHERE owner_id=? AND service=?"
      )
      .get(ownerId, service) as
      { connection_id: string | null; grant_ciphertext: string | null } | undefined;
    if (!row?.connection_id || !row.grant_ciphertext || !this.cipher) return null;
    return this.cipher.open(ownerId, service, row.grant_ciphertext);
  }

  /** Optimistic-concurrency token refresh; rejects on concurrent revision change. */
  refreshGrant(input: {
    ownerId: string;
    service: GoogleServiceKind;
    expectedVersion: number;
    grant: GoogleMailCalendarGrant;
  }): void {
    this.transaction(() => {
      this.epoch(input.ownerId);
      const result = this.db
        .prepare(
          "UPDATE kosmora_service_connections SET grant_ciphertext=?, grant_version=grant_version+1, updated_at=? WHERE owner_id=? AND service=? AND grant_version=?"
        )
        .run(
          this.cipher!.seal(input.ownerId, input.grant),
          this.now(),
          input.ownerId,
          input.service,
          input.expectedVersion
        );
      if (result.changes !== 1) throw new DriveStorageError("DRIVE_GRANT_CHANGED");
    });
  }

  currentGrantVersion(ownerId: string, service: GoogleServiceKind): number | null {
    const row = this.db
      .prepare(
        "SELECT grant_version FROM kosmora_service_connections WHERE owner_id=? AND service=?"
      )
      .get(ownerId, service) as { grant_version: number } | undefined;
    return row ? row.grant_version : null;
  }

  connectionId(ownerId: string, service: GoogleServiceKind): string | null {
    this.owner(ownerId);
    const row = this.db
      .prepare(
        "SELECT connection_id FROM kosmora_service_connections WHERE owner_id=? AND service=?"
      )
      .get(ownerId, service) as { connection_id: string | null } | undefined;
    return row?.connection_id ?? null;
  }

  /** Revoke: nulls the grant, keeps the connection tombstone and the operation journal. */
  disconnect(ownerId: string, service: GoogleServiceKind): void {
    this.transaction(() => {
      this.epoch(ownerId);
      this.ensureSchema();
      this.db
        .prepare(
          "UPDATE kosmora_service_connections SET grant_ciphertext=NULL, grant_version=grant_version+1, updated_at=? WHERE owner_id=? AND service=?"
        )
        .run(this.now(), ownerId, service);
    });
  }

  // ---- Operation journal (idempotency + lost-response recovery) ----

  /** Reserve one external operation before any network effect. A repeated
   * client_request_id returns the SAME reservation instead of a second effect.
   * `context` stores the reviewed payload (no tokens, no provider ids yet). */
  reserveOperation(input: {
    ownerId: string;
    service: GoogleServiceKind;
    clientRequestId: string;
    kind: string;
    summary: string;
    context: unknown;
  }): {
    operationId: string;
    state: string;
    result: unknown;
  } {
    this.owner(input.ownerId);
    this.ensureSchema();
    const existing = this.db
      .prepare(
        "SELECT operation_id,state,result_json FROM kosmora_service_operations WHERE owner_id=? AND service=? AND client_request_id=?"
      )
      .get(input.ownerId, input.service, input.clientRequestId) as
      { operation_id: string; state: string; result_json: string | null } | undefined;
    if (existing)
      return {
        operationId: existing.operation_id,
        state: existing.state,
        result: existing.result_json ? JSON.parse(existing.result_json) : null
      };
    const operationId = randomUUID();
    this.db
      .prepare(
        "INSERT INTO kosmora_service_operations (operation_id,owner_id,service,client_request_id,kind,summary,state,result_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)"
      )
      .run(
        operationId,
        input.ownerId,
        input.service,
        input.clientRequestId,
        input.kind,
        input.summary.slice(0, 300),
        "reserved",
        JSON.stringify(input.context ?? {}).slice(0, 8000),
        this.now(),
        this.now()
      );
    return { operationId, state: "reserved", result: null };
  }

  /** Attach provider-side ids to a still-unresolved operation (draft created,
   * but send not yet confirmed). Never changes the operation state. */
  recordOperationContext(input: {
    ownerId: string;
    service: GoogleServiceKind;
    operationId: string;
    context: unknown;
  }): void {
    this.transaction(() => {
      const changes = this.db
        .prepare(
          "UPDATE kosmora_service_operations SET result_json=?, updated_at=? WHERE operation_id=? AND owner_id=? AND service=? AND state IN ('reserved','uncertain')"
        )
        .run(
          JSON.stringify(input.context).slice(0, 8000),
          this.now(),
          input.operationId,
          input.ownerId,
          input.service
        );
      if (changes.changes !== 1) throw new DriveStorageError("DRIVE_OPERATION_CONFLICT");
    });
  }

  /** Record the observed external outcome. `uncertain` keeps the reservation
   * unresolved so a retry can reconcile instead of duplicating the effect. */
  completeOperation(input: {
    ownerId: string;
    service: GoogleServiceKind;
    operationId: string;
    state: "completed" | "uncertain" | "failed";
    result?: unknown;
  }): void {
    this.transaction(() => {
      this.epoch(input.ownerId);
      const resultJson =
        input.result === undefined ? null : JSON.stringify(input.result).slice(0, 8000);
      const changes = this.db
        .prepare(
          "UPDATE kosmora_service_operations SET state=?, result_json=?, updated_at=? WHERE operation_id=? AND owner_id=? AND service=? AND state IN ('reserved','uncertain')"
        )
        .run(input.state, resultJson, this.now(), input.operationId, input.ownerId, input.service);
      if (changes.changes !== 1) throw new DriveStorageError("DRIVE_OPERATION_CONFLICT");
    });
  }

  /** Read one operation for recovery/diagnosis. */
  operation(
    ownerId: string,
    service: GoogleServiceKind,
    operationId: string
  ): {
    operationId: string;
    kind: string;
    summary: string;
    state: string;
    result: unknown;
    createdAt: string;
    updatedAt: string;
  } | null {
    this.owner(ownerId);
    const row = this.db
      .prepare(
        "SELECT operation_id,kind,summary,state,result_json,created_at,updated_at FROM kosmora_service_operations WHERE operation_id=? AND owner_id=? AND service=?"
      )
      .get(operationId, ownerId, service) as
      | {
          operation_id: string;
          kind: string;
          summary: string;
          state: string;
          result_json: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      operationId: row.operation_id,
      kind: row.kind,
      summary: row.summary,
      state: row.state,
      result: row.result_json ? (JSON.parse(row.result_json) as unknown) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  /** Bounded recent journal for the owner panel; no tokens, no bodies. */
  listOperations(
    ownerId: string,
    service: GoogleServiceKind,
    limit = 20
  ): Array<{
    operationId: string;
    kind: string;
    summary: string;
    state: string;
    createdAt: string;
    updatedAt: string;
  }> {
    this.owner(ownerId);
    const rows = this.db
      .prepare(
        "SELECT operation_id,kind,summary,state,created_at,updated_at FROM kosmora_service_operations WHERE owner_id=? AND service=? ORDER BY created_at DESC, operation_id DESC LIMIT ?"
      )
      .all(ownerId, service, Math.min(Math.max(limit, 1), 100)) as Array<{
      operation_id: string;
      kind: string;
      summary: string;
      state: string;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      operationId: row.operation_id,
      kind: row.kind,
      summary: row.summary,
      state: row.state,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    }));
  }
}
