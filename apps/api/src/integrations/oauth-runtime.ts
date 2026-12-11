import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { IdentityContext } from "@cosmora/contracts";
import { createServiceConnection, type ServiceId } from "../service-integrations.js";
import {
  ServiceAccountStore,
  ServiceGrantCipher,
  type ConnectTicket,
  type GrantContext,
  type Scope
} from "./oauth-store.js";
import {
  authorizationUrl,
  configuredOAuthProviders,
  exchangeOAuth,
  serviceProvider,
  serviceWriteScope,
  type OAuthProvider
} from "./oauth-providers.js";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const nonce = (value: string) => /^[A-Za-z0-9_-]{43}$/u.test(value);
type Pending = {
  ticket: ConnectTicket;
  provider: OAuthProvider;
  session: string;
  proof: string;
  verifier: string;
  write: boolean;
  until: number;
};

export class ServiceAccounts {
  private readonly pending = new Map<string, Pending>();
  private readonly refreshes = new Map<string, Promise<string>>();
  private readonly refreshOwners = new Map<string, string>();
  private readonly finishing = new Map<string, Promise<void>>();
  private readonly blocked = new Set<string>();
  private readonly writes = new Map<string, Set<Promise<Response>>>();
  private guard: (scope: Scope) => boolean = () => true;
  constructor(
    readonly store: ServiceAccountStore,
    private readonly providers: readonly OAuthProvider[],
    readonly origin: string,
    private readonly request: typeof fetch = fetch,
    private readonly now = Date.now
  ) {}
  available(service: ServiceId) {
    return this.providers.some((item) => item.id === serviceProvider(service));
  }
  setExecutionGuard(guard: (scope: Scope) => boolean) {
    this.guard = guard;
  }
  state(scope: Scope) {
    const row = this.store.row(scope);
    return {
      oauth_available: this.available(scope.service),
      managed: Boolean(row),
      write_available: this.available(scope.service) && Boolean(serviceWriteScope(scope.service)),
      write_enabled: this.writeEnabled(scope),
      state: row?.status ?? "disconnected",
      can_disconnect: Boolean(row?.connection_id),
      chat_enabled: row?.chat_enabled === 1
    };
  }
  private active(scope: Scope) {
    if (this.blocked.has(scope.ownerId) || !this.guard(scope)) throw Error("OWNER_DATA_FENCED");
    this.store.epoch(scope.ownerId);
  }
  writeEnabled(scope: Scope) {
    const required = serviceWriteScope(scope.service);
    const row = this.store.row(scope);
    if (!required || !row?.grant_ciphertext) return false;
    try {
      return this.store.grant(this.store.context(scope)).grant.scope.includes(required);
    } catch {
      return false;
    }
  }
  writeContext(scope: Scope) {
    this.active(scope);
    const context = this.store.context(scope);
    this.assertWrite(context);
    return context;
  }
  private assertWrite(context: GrantContext) {
    this.active(context);
    const required = serviceWriteScope(context.service);
    if (!required || !this.store.grant(context).grant.scope.includes(required))
      throw Error("SERVICE_WRITE_SCOPE_REQUIRED");
  }
  async requestWriteResource(
    context: GrantContext,
    url: URL,
    init: RequestInit,
    beforeDispatch?: () => void
  ) {
    this.assertWrite(context);
    const token = await this.token(context);
    this.assertWrite(context);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    beforeDispatch?.();
    const job = this.request(url, {
      ...init,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(10_000)
    });
    const mutation = init.method === "POST" || init.method === "PATCH";
    const pending = this.writes.get(context.ownerId) ?? new Set<Promise<Response>>();
    if (mutation) {
      this.writes.set(context.ownerId, pending);
      pending.add(job);
    }
    try {
      const response = await job;
      if (response.status === 401) this.store.requireReconnect(context);
      return response;
    } finally {
      if (mutation) {
        pending.delete(job);
        if (!pending.size) this.writes.delete(context.ownerId);
      }
    }
  }
  assertWriteContext(context: GrantContext) {
    this.assertWrite(context);
  }
  begin(identity: IdentityContext, projectId: string, service: ServiceId, write = false) {
    const scope = { ownerId: identity.owner_id, projectId, service };
    this.active(scope);
    const slot = JSON.stringify([identity.owner_id, projectId, service]);
    if (this.finishing.has(slot)) throw Error("SERVICE_OAUTH_BUSY");
    const provider = this.providers.find((item) => item.id === serviceProvider(service));
    if (!provider || (write && !serviceWriteScope(service)))
      throw Error("SERVICE_OAUTH_UNAVAILABLE");
    for (const [key, item] of this.pending)
      if (
        item.until <= this.now() ||
        (item.ticket.ownerId === scope.ownerId &&
          item.ticket.projectId === projectId &&
          item.ticket.service === service)
      )
        this.pending.delete(key);
    if (this.pending.size >= 256) throw Error("SERVICE_OAUTH_BUSY");
    const ticket = this.store.begin(scope),
      state = randomBytes(32).toString("base64url"),
      proof = randomBytes(32).toString("base64url"),
      verifier = randomBytes(32).toString("base64url");
    this.pending.set(hash(state), {
      ticket,
      provider,
      session: hash(identity.session_id),
      proof: hash(proof),
      verifier,
      write,
      until: this.now() + 600_000
    });
    return {
      authorization_url: authorizationUrl(provider, service, state, verifier, write),
      state,
      proof,
      expires_at: this.now() + 600_000
    };
  }
  private lookup(identity: IdentityContext, state: string) {
    const item = nonce(state) ? this.pending.get(hash(state)) : undefined;
    if (
      !item ||
      item.until <= this.now() ||
      item.ticket.ownerId !== identity.owner_id ||
      item.session !== hash(identity.session_id)
    )
      throw Error("SERVICE_OAUTH_FAILED");
    this.active(item.ticket);
    this.store.assertTicket(item.ticket);
    return item;
  }
  callback(
    identity: IdentityContext,
    provider: string,
    query: { state?: string; code?: string; error?: string }
  ) {
    const target = new URL("/?surface=apps", this.origin);
    try {
      const item = this.lookup(identity, query.state ?? "");
      if (
        item.provider.id !== provider ||
        (!query.error && (!query.code || query.code.length > 2048))
      )
        throw Error();
      target.searchParams.set("project", item.ticket.projectId);
      target.hash = new URLSearchParams({
        integration_state: query.state!,
        integration_project: item.ticket.projectId,
        ...(query.error ? { integration_error: "denied" } : { integration_code: query.code! })
      }).toString();
    } catch {
      target.hash = "integration_result=failed";
    }
    return target.href;
  }
  async finish(
    identity: IdentityContext,
    projectId: string,
    input: { state: string; proof: string; code?: string; denied?: boolean }
  ) {
    const item = this.lookup(identity, input.state);
    if (
      item.ticket.projectId !== projectId ||
      !nonce(input.proof) ||
      !timingSafeEqual(Buffer.from(hash(input.proof), "hex"), Buffer.from(item.proof, "hex"))
    )
      throw Error("SERVICE_OAUTH_FAILED");
    this.pending.delete(hash(input.state));
    if (input.denied) return { state: "cancelled" };
    if (!input.code || input.code.length > 2048) throw Error("SERVICE_OAUTH_FAILED");
    const slot = JSON.stringify([identity.owner_id, projectId, item.ticket.service]);
    if (this.finishing.has(slot) || this.finishing.size >= 16) throw Error("SERVICE_OAUTH_BUSY");
    const job = (async () => {
      this.active(item.ticket);
      this.store.assertTicket(item.ticket);
      const grant = await exchangeOAuth(
        item.provider,
        item.ticket.service,
        { code: input.code!, verifier: item.verifier },
        this.request,
        this.now,
        undefined,
        item.write
      );
      this.active(item.ticket);
      this.store.assertTicket(item.ticket);
      this.store.connect(item.ticket, grant);
    })();
    this.finishing.set(slot, job);
    try {
      await job;
      return { state: "connected" };
    } finally {
      if (this.finishing.get(slot) === job) this.finishing.delete(slot);
    }
  }
  disconnect(scope: Scope) {
    this.active(scope);
    for (const [key, item] of this.pending)
      if (
        item.ticket.ownerId === scope.ownerId &&
        item.ticket.projectId === scope.projectId &&
        item.ticket.service === scope.service
      )
        this.pending.delete(key);
    this.store.disconnect(scope);
  }
  connection(scope: Scope) {
    this.active(scope);
    const row = this.store.row(scope);
    if (!row?.connection_id || !["connected", "refreshing"].includes(row.status)) return;
    const context = this.store.context(scope);
    const connection = createServiceConnection(
      { ...scope, revision: context.connectionId },
      () => this.token(context),
      this.request,
      () => {
        this.active(scope);
        this.store.assert(context);
      }
    );
    return {
      ...connection,
      execute: async (operation: string, input: unknown) => {
        try {
          return await connection.execute(operation, input);
        } catch (error) {
          if (error instanceof Error && error.message === "SERVICE_RECONNECT_REQUIRED")
            this.store.requireReconnect(context);
          throw error;
        }
      }
    };
  }
  private async token(context: GrantContext): Promise<string> {
    this.active(context);
    this.store.assert(context);
    const existing = this.refreshes.get(context.connectionId);
    if (existing) return existing;
    const { grant, version } = this.store.grant(context),
      row = this.store.row(context)!;
    if (row.status === "refreshing") throw Error("SERVICE_RECONNECT_REQUIRED"); // A prior process lost a rotating refresh response: never replay it.
    if (grant.expiresAt === null || grant.expiresAt > this.now() + 60_000) return grant.accessToken;
    const provider = this.providers.find((item) => item.id === serviceProvider(context.service));
    if (!provider || !grant.refreshToken) {
      this.store.claimRefresh(context, version);
      this.store.failRefresh(context);
      throw Error("SERVICE_RECONNECT_REQUIRED");
    }
    this.store.claimRefresh(context, version);
    const job = (async () => {
      try {
        const next = await exchangeOAuth(
          provider,
          context.service,
          { refreshToken: grant.refreshToken! },
          this.request,
          this.now,
          grant
        );
        this.active(context);
        this.store.finishRefresh(context, version, next);
        return next.accessToken;
      } catch {
        this.store.failRefresh(context);
        throw Error("SERVICE_RECONNECT_REQUIRED");
      }
    })();
    this.refreshes.set(context.connectionId, job);
    this.refreshOwners.set(context.connectionId, context.ownerId);
    try {
      return await job;
    } finally {
      if (this.refreshes.get(context.connectionId) === job) {
        this.refreshes.delete(context.connectionId);
        this.refreshOwners.delete(context.connectionId);
      }
    }
  }
  async quiesce(owner: string) {
    this.blocked.add(owner);
    for (const [key, item] of this.pending)
      if (item.ticket.ownerId === owner) this.pending.delete(key);
    await Promise.allSettled([
      ...[...this.finishing.entries()]
        .filter(([slot]) => (JSON.parse(slot) as string[])[0] === owner)
        .map(([, job]) => job),
      ...[...this.refreshes.entries()]
        .filter(([connectionId]) => this.refreshOwners.get(connectionId) === owner)
        .map(([, job]) => job),
      ...(this.writes.get(owner) ?? [])
    ]);
  }
  resume(owner: string) {
    this.blocked.delete(owner);
  }
}
export function configuredServiceAccounts(
  db: DatabaseSync,
  origin: string,
  env: NodeJS.ProcessEnv = process.env,
  request: typeof fetch = fetch
) {
  const key = env.KOSMORA_INTEGRATION_ENCRYPTION_KEY;
  if (!key) return;
  const bytes = Buffer.from(key, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== key) throw Error("SERVICE_KEY_REQUIRED");
  const providers = configuredOAuthProviders(origin, env);
  return new ServiceAccounts(
    new ServiceAccountStore(db, new ServiceGrantCipher(bytes)),
    providers,
    new URL(origin).origin,
    request
  );
}
