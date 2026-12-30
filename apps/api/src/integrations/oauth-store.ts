import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ServiceId } from "../service-integrations.js";

export type Scope = { ownerId: string; projectId: string; service: ServiceId };
export type OAuthGrant = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number | null;
  scope: string[];
};
export type AccountRow = {
  owner_id: string;
  project_id: string;
  service: ServiceId;
  revision: number;
  connection_id: string | null;
  grant_ciphertext: string | null;
  grant_version: number;
  chat_enabled: number;
  status: "disconnected" | "connected" | "refreshing" | "reauth_required";
  updated_at: string;
};
export type ConnectTicket = Scope & { epoch: number; revision: number };
export type GrantContext = Scope & { epoch: number; connectionId: string };
const token = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9._~+/-]{1,8190}={0,2}$/u.test(value);
export function validOAuthGrant(value: unknown): value is OAuthGrant {
  if (!value || typeof value !== "object") return false;
  const grant = value as OAuthGrant;
  return (
    token(grant.accessToken) &&
    (grant.refreshToken === undefined || token(grant.refreshToken)) &&
    (grant.expiresAt === null || (Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > 0)) &&
    Array.isArray(grant.scope) &&
    grant.scope.length <= 32 &&
    grant.scope.every((item) => typeof item === "string" && item.length > 0 && item.length <= 256)
  );
}
/** Adapted from the existing DriveGrantCipher; domain separation additionally binds project/service. */
export class ServiceGrantCipher {
  private readonly key: Buffer;
  constructor(key: Uint8Array) {
    if (key.byteLength !== 32) throw Error("SERVICE_KEY_REQUIRED");
    this.key = Buffer.from(key);
  }
  private aad(scope: Scope) {
    return Buffer.from(
      JSON.stringify(["kosmora-service-grant-v1", scope.ownerId, scope.projectId, scope.service])
    );
  }
  seal(scope: Scope, grant: OAuthGrant) {
    if (!validOAuthGrant(grant)) throw Error("SERVICE_INVALID_GRANT");
    const value = JSON.stringify({
      accessToken: grant.accessToken,
      ...(grant.refreshToken ? { refreshToken: grant.refreshToken } : {}),
      expiresAt: grant.expiresAt,
      scope: grant.scope
    });
    return this.encrypt(this.aad(scope), value);
  }
  private encrypt(aad: Buffer, value: string) {
    const nonce = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", this.key, nonce);
    cipher.setAAD(aad);
    return [
      "v1",
      nonce.toString("base64url"),
      Buffer.concat([cipher.update(value, "utf8"), cipher.final()]).toString("base64url"),
      cipher.getAuthTag().toString("base64url")
    ].join(".");
  }
  open(scope: Scope, envelope: string): OAuthGrant {
    const value = this.decrypt(this.aad(scope), envelope, 32768);
    if (!validOAuthGrant(value)) throw Error("SERVICE_GRANT_UNREADABLE");
    return value;
  }
  meeting(scope: Pick<Scope, "projectId" | "ownerId">, id: string) {
    const aad = Buffer.from(
      JSON.stringify(["kosmora-work-mail-v1", scope.ownerId, scope.projectId, id])
    );
    return {
      seal: (value: unknown) => this.encrypt(aad, JSON.stringify(value)),
      open: (envelope: string) => this.decrypt(aad, envelope, 262144)
    };
  }
  private decrypt(aad: Buffer, envelope: string, max: number): unknown {
    try {
      if (envelope.length > max) throw Error();
      const [version, n, data, t, extra] = envelope.split(".");
      if (
        version !== "v1" ||
        !n ||
        !data ||
        !t ||
        extra !== undefined ||
        ![n, data, t].every((item) => /^[A-Za-z0-9_-]+$/u.test(item))
      )
        throw Error();
      const nonce = Buffer.from(n, "base64url"),
        tag = Buffer.from(t, "base64url"),
        encrypted = Buffer.from(data, "base64url");
      if (
        nonce.length !== 12 ||
        tag.length !== 16 ||
        nonce.toString("base64url") !== n ||
        tag.toString("base64url") !== t ||
        encrypted.toString("base64url") !== data
      )
        throw Error();
      const decipher = createDecipheriv("aes-256-gcm", this.key, nonce);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      const value: unknown = JSON.parse(
        Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8")
      );
      return value;
    } catch {
      throw Error("SERVICE_GRANT_UNREADABLE");
    }
  }
}
/** No startup DDL or plaintext tokens. Revision/epoch checks fence reconnect, refresh and erasure races. */
export class ServiceAccountStore {
  meeting(scope: Pick<Scope, "projectId" | "ownerId">, id: string) {
    return this.cipher.meeting(scope, id);
  }
  constructor(
    readonly db: DatabaseSync,
    private readonly cipher: ServiceGrantCipher,
    private readonly now = () => new Date().toISOString()
  ) {}
  private project(scope: Scope) {
    if (
      !this.db
        .prepare("SELECT 1 FROM projects WHERE id=? AND owner_id=?")
        .get(scope.projectId, scope.ownerId)
    )
      throw Error("PROJECT_NOT_FOUND");
  }
  epoch(owner: string, expected?: number) {
    const row = this.db
      .prepare("SELECT epoch,state FROM kosmora_owner_data_lifecycle WHERE owner_id=?")
      .get(owner) as { epoch: number; state: string } | undefined;
    const epoch = row?.epoch ?? 0;
    if ((row && row.state !== "active") || (expected !== undefined && expected !== epoch))
      throw Error("OWNER_DATA_FENCED");
    return epoch;
  }
  row(scope: Scope): AccountRow | undefined {
    return this.db
      .prepare(
        "SELECT * FROM kosmora_service_accounts WHERE owner_id=? AND project_id=? AND service=?"
      )
      .get(scope.ownerId, scope.projectId, scope.service) as AccountRow | undefined;
  }
  begin(scope: Scope): ConnectTicket {
    this.project(scope);
    const epoch = this.epoch(scope.ownerId);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO kosmora_service_accounts(owner_id,project_id,service,updated_at) VALUES(?,?,?,?)"
      )
      .run(scope.ownerId, scope.projectId, scope.service, this.now());
    return { ...scope, epoch, revision: this.row(scope)!.revision };
  }
  assertTicket(ticket: ConnectTicket) {
    this.project(ticket);
    this.epoch(ticket.ownerId, ticket.epoch);
    if (this.row(ticket)?.revision !== ticket.revision) throw Error("SERVICE_CONNECTION_CHANGED");
  }
  connect(ticket: ConnectTicket, grant: OAuthGrant) {
    this.assertTicket(ticket);
    const id = randomUUID(),
      encrypted = this.cipher.seal(ticket, grant);
    if (
      !this.db
        .prepare(
          "UPDATE kosmora_service_accounts SET revision=revision+1,connection_id=?,grant_ciphertext=?,grant_version=0,chat_enabled=0,status='connected',updated_at=? WHERE owner_id=? AND project_id=? AND service=? AND revision=?"
        )
        .run(
          id,
          encrypted,
          this.now(),
          ticket.ownerId,
          ticket.projectId,
          ticket.service,
          ticket.revision
        ).changes
    )
      throw Error("SERVICE_CONNECTION_CHANGED");
    return this.context(ticket);
  }
  context(scope: Scope): GrantContext {
    this.project(scope);
    const epoch = this.epoch(scope.ownerId),
      row = this.row(scope);
    if (!row?.connection_id || !["connected", "refreshing"].includes(row.status))
      throw Error("SERVICE_RECONNECT_REQUIRED");
    return { ...scope, epoch, connectionId: row.connection_id };
  }
  assert(context: GrantContext) {
    this.project(context);
    this.epoch(context.ownerId, context.epoch);
    const row = this.row(context);
    if (
      row?.connection_id !== context.connectionId ||
      !["connected", "refreshing"].includes(row.status)
    )
      throw Error("SERVICE_CONNECTION_CHANGED");
    return row;
  }
  grant(context: GrantContext) {
    const row = this.assert(context);
    return { grant: this.cipher.open(context, row.grant_ciphertext!), version: row.grant_version };
  }
  claimRefresh(context: GrantContext, version: number) {
    this.assert(context);
    if (
      !this.db
        .prepare(
          "UPDATE kosmora_service_accounts SET status='refreshing' WHERE owner_id=? AND project_id=? AND service=? AND connection_id=? AND grant_version=? AND status='connected'"
        )
        .run(context.ownerId, context.projectId, context.service, context.connectionId, version)
        .changes
    )
      throw Error("SERVICE_RECONNECT_REQUIRED");
  }
  finishRefresh(context: GrantContext, version: number, grant: OAuthGrant) {
    this.assert(context);
    const encrypted = this.cipher.seal(context, grant);
    if (
      !this.db
        .prepare(
          "UPDATE kosmora_service_accounts SET grant_ciphertext=?,grant_version=grant_version+1,status='connected',updated_at=? WHERE owner_id=? AND project_id=? AND service=? AND connection_id=? AND grant_version=? AND status='refreshing'"
        )
        .run(
          encrypted,
          this.now(),
          context.ownerId,
          context.projectId,
          context.service,
          context.connectionId,
          version
        ).changes
    )
      throw Error("SERVICE_CONNECTION_CHANGED");
  }
  failRefresh(context: GrantContext) {
    this.db
      .prepare(
        "UPDATE kosmora_service_accounts SET status='reauth_required',grant_ciphertext=NULL,grant_version=grant_version+1,updated_at=? WHERE owner_id=? AND project_id=? AND service=? AND connection_id=? AND status='refreshing'"
      )
      .run(this.now(), context.ownerId, context.projectId, context.service, context.connectionId);
  }
  disconnect(scope: Scope) {
    this.begin(scope);
    this.db
      .prepare(
        "UPDATE kosmora_service_accounts SET revision=revision+1,connection_id=NULL,grant_ciphertext=NULL,grant_version=grant_version+1,chat_enabled=0,status='disconnected',updated_at=? WHERE owner_id=? AND project_id=? AND service=?"
      )
      .run(this.now(), scope.ownerId, scope.projectId, scope.service);
  }
  setChat(scope: Scope, enabled: boolean) {
    const context = this.context(scope);
    this.assert(context);
    this.db
      .prepare(
        "UPDATE kosmora_service_accounts SET chat_enabled=?,updated_at=? WHERE owner_id=? AND project_id=? AND service=? AND connection_id=?"
      )
      .run(
        enabled ? 1 : 0,
        this.now(),
        scope.ownerId,
        scope.projectId,
        scope.service,
        context.connectionId
      );
  }
  requireReconnect(context: GrantContext) {
    this.db
      .prepare(
        "UPDATE kosmora_service_accounts SET status='reauth_required',grant_ciphertext=NULL,grant_version=grant_version+1,chat_enabled=0,updated_at=? WHERE owner_id=? AND project_id=? AND service=? AND connection_id=?"
      )
      .run(this.now(), context.ownerId, context.projectId, context.service, context.connectionId);
  }
}
