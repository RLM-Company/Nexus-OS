import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { requestPinnedPublicHttps } from "../mcp-transport.js";
import { readBoundedDriveBody } from "../cloud-storage/google-drive.js";
import { validOAuthGrant, type OAuthGrant } from "./oauth-store.js";
import type {
  CustomConnectorDraft,
  CustomConnectorStore,
  CustomScope
} from "./custom-connector-store.js";
import type { CustomConnectorGrantStore } from "./custom-connector-grant-store.js";

type Requirement = Extract<
  NonNullable<CustomConnectorDraft["operations"][number]["exact_auth"]>,
  { kind: "oauth2" }
>;
type Profile = {
  id: string;
  resource: string;
  authorize: string;
  token: string;
  clientId: string;
  clientSecret?: string;
  scopes: string[];
  redirect: string;
  allowRefresh?: boolean;
};
type Begin = {
  revision: number;
  draft_sha256: string;
  operations: string[];
  lifetime_seconds: number;
  max_calls: number;
  allow_refresh?: boolean;
};
type Pending = {
  scope: CustomScope;
  connector: string;
  session: string;
  epoch: number;
  input: Begin;
  requirement: Requirement;
  profile: Profile;
  expectedGeneration: string | null;
  verifier: string;
  expires: number;
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");
const scopePattern = /^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/u;
const record = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("CUSTOM_OAUTH_INVALID");
  return value as Record<string, unknown>;
};

function endpoint(value: unknown) {
  if (typeof value !== "string" || value.length > 512 || /[\s\\%?#]/u.test(value))
    throw Error("CUSTOM_OAUTH_PROFILE_INVALID");
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !url.hostname.includes(".") ||
    isIP(url.hostname.replace(/^\[|\]$/gu, "")) ||
    /(?:^|\.)(?:localhost|local|internal|home|lan|test|onion)\.?$/iu.test(url.hostname) ||
    !/^\/(?:[A-Za-z0-9_.-]+\/?)*$/u.test(url.pathname) ||
    /(?:^|\/)\.{1,2}(?:\/|$)/u.test(value.slice("https://".length))
  )
    throw Error("CUSTOM_OAUTH_PROFILE_INVALID");
  return url;
}

/** Operator registers exact resource and authorization endpoints separately from
 * uploaded documentation. Secrets are referenced by env name, never returned. */
export function configuredCustomOAuthProfiles(origin: string, env: NodeJS.ProcessEnv): Profile[] {
  try {
    const raw = env.KOSMORA_CUSTOM_OAUTH_PROFILES_JSON;
    if (!raw || Buffer.byteLength(raw) > 48_000) return [];
    const site = endpoint(origin);
    if (site.pathname !== "/") return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || !parsed.length || parsed.length > 16) return [];
    const ids = new Set<string>();
    const profiles = (parsed as unknown[]).map((value) => {
      const row = record(value);
      if (
        Object.keys(row).some(
          (key) =>
            ![
              "id",
              "resource",
              "authorize",
              "token",
              "client_id",
              "client_secret_env",
              "scopes",
              "allow_refresh"
            ].includes(key)
        ) ||
        (row.allow_refresh !== undefined && typeof row.allow_refresh !== "boolean") ||
        typeof row.id !== "string" ||
        !/^[a-z][a-z0-9_-]{0,31}$/u.test(row.id) ||
        ids.has(row.id) ||
        typeof row.client_id !== "string" ||
        !/^[\x21-\x7e]{1,512}$/u.test(row.client_id) ||
        !Array.isArray(row.scopes) ||
        row.scopes.length > 32 ||
        row.scopes.some(
          (scope: unknown) => typeof scope !== "string" || !scopePattern.test(scope)
        ) ||
        new Set(row.scopes).size !== row.scopes.length
      )
        throw Error("CUSTOM_OAUTH_PROFILE_INVALID");
      ids.add(row.id);
      let clientSecret: string | undefined;
      if (row.client_secret_env !== undefined) {
        if (
          typeof row.client_secret_env !== "string" ||
          !/^KOSMORA_CUSTOM_OAUTH_SECRET_[A-Z0-9_]{1,64}$/u.test(row.client_secret_env)
        )
          throw Error("CUSTOM_OAUTH_PROFILE_INVALID");
        clientSecret = env[row.client_secret_env];
        if (!clientSecret || !/^[\x21-\x7e]{1,4096}$/u.test(clientSecret))
          throw Error("CUSTOM_OAUTH_PROFILE_INVALID");
      }
      const resource = endpoint(row.resource);
      return {
        id: row.id,
        resource: resource.origin + resource.pathname.replace(/\/$/u, ""),
        authorize: endpoint(row.authorize).href,
        token: endpoint(row.token).href,
        clientId: row.client_id,
        ...(clientSecret ? { clientSecret } : {}),
        scopes: [...(row.scopes as string[])].sort(),
        ...(row.allow_refresh === true ? { allowRefresh: true } : {}),
        redirect: site.origin + "/api/v1/integrations/custom-oauth/" + row.id + "/callback"
      };
    });
    // Avoid ambiguous resource/issuer routing or reuse of a callback profile.
    if (
      new Set(
        profiles.map((profile) =>
          JSON.stringify([profile.resource, profile.authorize, profile.token])
        )
      ).size !== profiles.length
    )
      return [];
    return profiles;
  } catch {
    return [];
  }
}

export function matchingCustomOAuthProfile(
  profiles: readonly Profile[],
  draft: CustomConnectorDraft,
  operation: string
) {
  const requirement = draft.operations.find((candidate) => candidate.id === operation)?.exact_auth;
  if (requirement?.kind !== "oauth2" || !requirement.scopes.length) return undefined;
  return profiles.find(
    (item) =>
      item.resource === draft.base_url &&
      item.authorize === requirement.authorization_url &&
      item.token === requirement.token_url &&
      requirement.scopes.every((value) => item.scopes.includes(value))
  );
}

export function customOAuthProfileDigest(profile: Profile) {
  return hash(
    JSON.stringify([
      profile.id,
      profile.resource,
      profile.authorize,
      profile.token,
      profile.clientId,
      profile.redirect,
      profile.scopes,
      profile.allowRefresh === true
    ])
  );
}

export async function exchangeCustomOAuth(
  profile: Profile,
  requirement: Requirement,
  code: string,
  verifier: string,
  guard: () => void,
  request: typeof requestPinnedPublicHttps = requestPinnedPublicHttps,
  now = Date.now,
  retainRefresh = false
): Promise<OAuthGrant> {
  try {
    guard();
    if (retainRefresh && !profile.allowRefresh) throw Error();
    const response = await request(
      new URL(profile.token),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          redirect_uri: profile.redirect,
          client_id: profile.clientId,
          ...(profile.clientSecret ? { client_secret: profile.clientSecret } : {})
        }).toString()
      },
      guard,
      "CUSTOM_OAUTH"
    );
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      throw Error();
    }
    const data = record(
      JSON.parse((await readBoundedDriveBody(response, 32_768)).toString("utf8")) as unknown
    );
    guard();
    const scopes =
      data.scope === undefined
        ? requirement.scopes
        : typeof data.scope === "string"
          ? data.scope.split(" ").filter(Boolean).sort()
          : null;
    if (
      !scopes ||
      JSON.stringify(scopes) !== JSON.stringify(requirement.scopes) ||
      typeof data.token_type !== "string" ||
      data.token_type.toLowerCase() !== "bearer" ||
      typeof data.expires_in !== "number" ||
      !Number.isSafeInteger(data.expires_in) ||
      data.expires_in < 60 ||
      data.expires_in > 31_536_000
    )
      throw Error();
    const grant = {
      accessToken: data.access_token,
      ...(retainRefresh && data.refresh_token !== undefined
        ? { refreshToken: data.refresh_token }
        : {}),
      expiresAt: now() + data.expires_in * 1000,
      scope: scopes
    };
    if (!validOAuthGrant(grant)) throw Error();
    return grant;
  } catch {
    throw Error("CUSTOM_OAUTH_EXCHANGE_FAILED");
  }
}

export async function refreshCustomOAuth(
  profile: Profile,
  requirement: Requirement,
  refreshToken: string,
  guard: () => void,
  request: typeof requestPinnedPublicHttps = requestPinnedPublicHttps,
  now = Date.now
): Promise<OAuthGrant> {
  try {
    guard();
    if (!profile.allowRefresh) throw Error();
    const response = await request(
      new URL(profile.token),
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded"
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: profile.clientId,
          scope: requirement.scopes.join(" "),
          ...(profile.clientSecret ? { client_secret: profile.clientSecret } : {})
        }).toString()
      },
      guard,
      "CUSTOM_OAUTH"
    );
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      throw Error();
    }
    const data = record(
      JSON.parse((await readBoundedDriveBody(response, 32_768)).toString("utf8")) as unknown
    );
    guard();
    const scopes =
      data.scope === undefined
        ? requirement.scopes
        : typeof data.scope === "string"
          ? data.scope.split(" ").filter(Boolean).sort()
          : null;
    if (
      !scopes ||
      JSON.stringify(scopes) !== JSON.stringify(requirement.scopes) ||
      typeof data.token_type !== "string" ||
      data.token_type.toLowerCase() !== "bearer" ||
      typeof data.expires_in !== "number" ||
      !Number.isSafeInteger(data.expires_in) ||
      data.expires_in < 60 ||
      data.expires_in > 31_536_000
    )
      throw Error();
    const grant = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token === undefined ? refreshToken : data.refresh_token,
      expiresAt: now() + data.expires_in * 1000,
      scope: scopes
    };
    if (!validOAuthGrant(grant)) throw Error();
    return grant;
  } catch {
    throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
  }
}

export class CustomConnectorOAuth {
  private readonly pending = new Map<string, Pending>();
  private readonly active = new Map<
    string,
    { item: Pending; cancelled: boolean; done: Promise<unknown> }
  >();
  constructor(
    private readonly drafts: CustomConnectorStore,
    private readonly grants: CustomConnectorGrantStore,
    private readonly profiles: readonly Profile[],
    private readonly epoch: (owner: string) => number,
    private readonly allowed: (scope: CustomScope) => boolean,
    private readonly exchange = exchangeCustomOAuth,
    private readonly now = Date.now,
    private readonly refreshExchange = refreshCustomOAuth
  ) {}

  private requirement(scope: CustomScope, id: string, input: Begin) {
    const saved = this.drafts.read(scope, id);
    if (
      saved.state !== "draft" ||
      saved.revision !== input.revision ||
      saved.draft.draft_sha256 !== input.draft_sha256
    )
      throw Error("CUSTOM_REVISION_CONFLICT");
    if (
      !Array.isArray(input.operations) ||
      !input.operations.length ||
      input.operations.length > 32 ||
      new Set(input.operations).size !== input.operations.length ||
      !Number.isSafeInteger(input.lifetime_seconds) ||
      input.lifetime_seconds < 60 ||
      input.lifetime_seconds > 86400 ||
      !Number.isSafeInteger(input.max_calls) ||
      input.max_calls < 1 ||
      input.max_calls > 100
    )
      throw Error("CUSTOM_GRANT_INPUT_INVALID");
    const operations = input.operations.map((op) =>
      saved.draft.operations.find((candidate) => candidate.id === op)
    );
    const requirement = operations[0]?.exact_auth;
    if (
      requirement?.kind !== "oauth2" ||
      operations.some((op) => JSON.stringify(op?.exact_auth) !== JSON.stringify(requirement))
    )
      throw Error("CUSTOM_OAUTH_REQUIREMENT_INVALID");
    const profile = matchingCustomOAuthProfile(this.profiles, saved.draft, input.operations[0]!);
    if (!profile || (input.allow_refresh === true && !profile.allowRefresh))
      throw Error("CUSTOM_OAUTH_UNAVAILABLE");
    return { requirement, profile };
  }

  private assert(item: Pending) {
    if (
      !this.allowed(item.scope) ||
      this.epoch(item.scope.ownerId) !== item.epoch ||
      item.expires <= this.now()
    )
      throw Error("CUSTOM_OAUTH_CHANGED");
    this.requirement(item.scope, item.connector, item.input);
    if (
      (this.grants.status(item.scope, item.connector).grant?.generation ?? null) !==
      item.expectedGeneration
    )
      throw Error("CUSTOM_OAUTH_CHANGED");
  }

  begin(scope: CustomScope, id: string, session: string, input: Begin) {
    if (!session || !this.allowed(scope)) throw Error("CUSTOM_OAUTH_CHANGED");
    const epoch = this.epoch(scope.ownerId);
    const { requirement, profile } = this.requirement(scope, id, input);
    this.cancel(scope, id);
    for (const [key, item] of this.pending)
      if (item.expires <= this.now()) this.pending.delete(key);
    if (
      this.pending.size >= 256 ||
      [...this.pending.values()].filter((item) => item.scope.ownerId === scope.ownerId).length >= 4
    )
      throw Error("CUSTOM_OAUTH_BUSY");
    const state = random(),
      verifier = random();
    const item: Pending = {
      scope: { ...scope },
      connector: id,
      session: hash(session),
      epoch,
      input: { ...input, operations: [...input.operations] },
      requirement,
      profile,
      expectedGeneration: this.grants.status(scope, id).grant?.generation ?? null,
      verifier,
      expires: this.now() + 600_000
    };
    this.pending.set(hash(state), item);
    const url = new URL(profile.authorize);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: profile.clientId,
      redirect_uri: profile.redirect,
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      ...(requirement.scopes.length ? { scope: requirement.scopes.join(" ") } : {})
    }).toString();
    return { authorization_url: url.href, expires_at: item.expires };
  }

  cancel(scope: CustomScope, id: string) {
    const matches = (item: Pending) =>
      item.scope.ownerId === scope.ownerId &&
      item.scope.projectId === scope.projectId &&
      item.connector === id;
    for (const [key, item] of this.pending) if (matches(item)) this.pending.delete(key);
    for (const entry of this.active.values()) if (matches(entry.item)) entry.cancelled = true;
  }

  async finish(
    owner: string,
    session: string,
    provider: string,
    query: { state?: string; code?: string; error?: string },
    assertContext: () => void = () => {}
  ) {
    assertContext();
    const key = query.state && /^[A-Za-z0-9_-]{43}$/u.test(query.state) ? hash(query.state) : "";
    const item = this.pending.get(key);
    if (
      !item ||
      item.scope.ownerId !== owner ||
      item.session !== hash(session) ||
      item.profile.id !== provider
    )
      throw Error("CUSTOM_OAUTH_CHANGED");
    this.assert(item);
    this.pending.delete(key);
    if (query.error)
      return {
        project_id: item.scope.projectId,
        connector_id: item.connector,
        status: "cancelled"
      };
    if (!query.code || !/^[\x21-\x7e]{1,2048}$/u.test(query.code) || this.active.size >= 16)
      throw Error("CUSTOM_OAUTH_CHANGED");
    const entry = { item, cancelled: false, done: Promise.resolve() as Promise<unknown> };
    const guard = () => {
      if (entry.cancelled) throw Error("CUSTOM_OAUTH_CHANGED");
      assertContext();
      this.assert(item);
    };
    const code = query.code;
    const job = Promise.resolve().then(async () => {
      guard();
      const grant = await this.exchange(
        item.profile,
        item.requirement,
        code,
        item.verifier,
        guard,
        undefined,
        this.now,
        item.input.allow_refresh === true && item.profile.allowRefresh === true
      );
      guard();
      if (
        !validOAuthGrant(grant) ||
        grant.expiresAt === null ||
        JSON.stringify(grant.scope) !== JSON.stringify(item.requirement.scopes)
      )
        throw Error("CUSTOM_OAUTH_EXCHANGE_FAILED");
      this.grants.connectOAuth(
        item.scope,
        item.connector,
        { ...item.input, credential: { kind: "bearer", value: grant.accessToken } },
        {
          requirement: item.requirement,
          expiresAt: grant.expiresAt,
          expectedGeneration: item.expectedGeneration,
          profileSha256: customOAuthProfileDigest(item.profile),
          ...(item.input.allow_refresh === true &&
          item.profile.allowRefresh === true &&
          grant.refreshToken
            ? { refreshToken: grant.refreshToken }
            : {})
        }
      );
    });
    entry.done = job;
    this.active.set(key, entry);
    try {
      await job;
      return {
        project_id: item.scope.projectId,
        connector_id: item.connector,
        status: "connected"
      };
    } finally {
      this.active.delete(key);
    }
  }

  /** Called only inside the confirmed execution path; never by status or preview. */
  async refreshIfNeeded(
    scope: CustomScope,
    id: string,
    revision: number,
    generation: string,
    operation: string,
    guard: () => void
  ) {
    guard();
    const ticket = this.grants.claimRefresh(scope, id, revision, generation, operation);
    if (!ticket) return;
    try {
      const profile = matchingCustomOAuthProfile(this.profiles, ticket.saved.draft, operation);
      const requirement = ticket.saved.draft.operations.find(
        (candidate) => candidate.id === operation
      )?.exact_auth;
      if (
        !profile?.allowRefresh ||
        customOAuthProfileDigest(profile) !== ticket.profileSha256 ||
        requirement?.kind !== "oauth2"
      )
        throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      const check = () => {
        guard();
        if (!this.allowed(scope)) throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      };
      check();
      const grant = await this.refreshExchange(
        profile,
        requirement,
        ticket.refreshToken,
        check,
        undefined,
        this.now
      );
      check();
      if (
        !validOAuthGrant(grant) ||
        grant.expiresAt === null ||
        !grant.refreshToken ||
        JSON.stringify(grant.scope) !== JSON.stringify(requirement.scopes)
      )
        throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
      this.grants.finishRefresh(
        scope,
        id,
        revision,
        generation,
        operation,
        {
          accessToken: grant.accessToken,
          refreshToken: grant.refreshToken,
          expiresAt: grant.expiresAt
        },
        ticket.profileSha256
      );
    } catch {
      this.grants.failRefresh(scope, generation);
      throw Error("CUSTOM_OAUTH_REAUTH_REQUIRED");
    }
  }

  async quiesce(owner: string) {
    for (const [key, item] of this.pending)
      if (item.scope.ownerId === owner) this.pending.delete(key);
    const entries = [...this.active.values()].filter((entry) => entry.item.scope.ownerId === owner);
    for (const entry of entries) entry.cancelled = true;
    await Promise.allSettled(entries.map((entry) => entry.done));
  }
}
