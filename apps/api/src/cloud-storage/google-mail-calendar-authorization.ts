import { createHash, randomBytes } from "node:crypto";
import { readBoundedDriveBody } from "./google-drive.js";
import {
  GOOGLE_TOKEN_ENDPOINT,
  GoogleServiceError,
  validGoogleServiceGrant,
  type GoogleMailCalendarGrant,
  type GoogleServiceKind
} from "./google-mail-calendar-contract.js";

type Pending = { ownerId: string; sessionHash: string; verifier: string; at: number };
const hash = (v: string) => createHash("sha256").update(v).digest("base64url");
const scopeString = (service: GoogleServiceKind): string =>
  service === "gmail"
    ? "https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.readonly"
    : "https://www.googleapis.com/auth/calendar.events";

/**
 * Dedicated per-service Google consent for the real Mail/Calendar connectors.
 * Pattern mirrors GoogleDriveAuthorization: PKCE S256, single-use short-lived
 * pending state, offline access, prompt=consent. Never extends the Google
 * sign-in flow's scopes. Tokens must only enter the encrypted owner-bound
 * server store, never an HTTP response or a model context.
 */
export class GoogleServiceAuthorization {
  readonly #pending = new Map<string, Pending>();
  readonly #clientId: string;
  readonly #clientSecret: string;
  readonly #redirectUri: string;
  readonly #request: typeof fetch;
  readonly #now: () => number;
  constructor(
    config: { clientId: string; clientSecret: string; redirectUri: string },
    request: typeof fetch = fetch,
    now = Date.now
  ) {
    let uri: URL;
    try {
      uri = new URL(config.redirectUri);
    } catch {
      throw new GoogleServiceError("SERVICE_OAUTH_CONFIGURATION_REQUIRED");
    }
    if (
      uri.protocol !== "https:" ||
      uri.username ||
      uri.password ||
      uri.hash ||
      uri.search ||
      !config.clientId ||
      config.clientId.length > 512 ||
      !config.clientSecret ||
      config.clientSecret.length > 4096
    )
      throw new GoogleServiceError("SERVICE_OAUTH_CONFIGURATION_REQUIRED");
    this.#clientId = config.clientId;
    this.#clientSecret = config.clientSecret;
    this.#redirectUri = uri.href;
    this.#request = request;
    this.#now = now;
  }

  begin(
    service: GoogleServiceKind,
    ownerId: string,
    sessionId: string
  ): { authorizationUrl: string; expiresAt: number } {
    if (!ownerId || ownerId.length > 128 || !sessionId || sessionId.length > 8192)
      throw new GoogleServiceError("SERVICE_AUTH_REQUIRED");
    const at = this.#now();
    for (const [key, item] of this.#pending)
      if (at - item.at >= 600_000 || at < item.at) this.#pending.delete(key);
    // At most one pending flow per owner/session/service.
    const sessionHash = hash(sessionId + "\0" + service);
    for (const [key, item] of this.#pending)
      if (item.ownerId === ownerId && item.sessionHash === sessionHash) this.#pending.delete(key);
    if (this.#pending.size >= 1024) throw new GoogleServiceError("SERVICE_AUTH_BUSY");
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    this.#pending.set(hash(state), { ownerId, sessionHash, verifier, at });
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.search = new URLSearchParams({
      client_id: this.#clientId,
      redirect_uri: this.#redirectUri,
      response_type: "code",
      scope: scopeString(service),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "false",
      state,
      code_challenge: hash(verifier),
      code_challenge_method: "S256"
    }).toString();
    return { authorizationUrl: url.href, expiresAt: at + 600_000 };
  }

  async finish(input: {
    service: GoogleServiceKind;
    ownerId: string;
    sessionId: string;
    state: string;
    code: string;
  }): Promise<GoogleMailCalendarGrant> {
    input = { ...input };
    if (
      !input.ownerId ||
      input.ownerId.length > 128 ||
      !input.sessionId ||
      input.sessionId.length > 8192 ||
      !/^[A-Za-z0-9_-]{43}$/.test(input.state) ||
      !input.code ||
      input.code.length > 2048
    )
      throw new GoogleServiceError("SERVICE_AUTH_FAILED");
    const key = hash(input.state);
    const pending = this.#pending.get(key);
    if (
      !pending ||
      pending.ownerId !== input.ownerId ||
      pending.sessionHash !== hash(input.sessionId + "\0" + input.service) ||
      this.#now() < pending.at ||
      this.#now() - pending.at >= 600_000
    )
      throw new GoogleServiceError("SERVICE_AUTH_FAILED");
    this.#pending.delete(key); // Consume BEFORE contacting Google, including uncertain outcomes.
    return this.exchange(input.service, {
      code: input.code,
      grant_type: "authorization_code",
      code_verifier: pending.verifier,
      redirect_uri: this.#redirectUri
    });
  }

  async refresh(grant: GoogleMailCalendarGrant): Promise<GoogleMailCalendarGrant> {
    grant = { ...grant };
    if (!validGoogleServiceGrant(grant)) throw new GoogleServiceError("SERVICE_AUTH_REQUIRED");
    return this.exchange(
      grant.service,
      {
        grant_type: "refresh_token",
        refresh_token: grant.refreshToken
      },
      grant
    );
  }

  cancel(ownerId: string, sessionId: string, service: GoogleServiceKind, state: string): void {
    const key = hash(state);
    const pending = this.#pending.get(key);
    if (pending?.ownerId === ownerId && pending.sessionHash === hash(sessionId + "\0" + service))
      this.#pending.delete(key);
  }

  private async exchange(
    service: GoogleServiceKind,
    fields: Record<string, string>,
    previous?: GoogleMailCalendarGrant
  ): Promise<GoogleMailCalendarGrant> {
    let data: Record<string, unknown>;
    try {
      const response = await this.#request(GOOGLE_TOKEN_ENDPOINT, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          ...fields,
          client_id: this.#clientId,
          client_secret: this.#clientSecret
        })
      });
      if (!response.ok) {
        if (previous && response.status === 400) {
          const failure: unknown = JSON.parse(
            (await readBoundedDriveBody(response, 32_768)).toString("utf8")
          );
          if (
            typeof failure === "object" &&
            failure !== null &&
            "error" in failure &&
            failure.error === "invalid_grant"
          )
            throw new GoogleServiceError("SERVICE_AUTH_REQUIRED");
          throw Error();
        }
        await response.body?.cancel();
        throw Error();
      }
      const value: unknown = JSON.parse(
        (await readBoundedDriveBody(response, 32_768)).toString("utf8")
      );
      if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
      data = value as Record<string, unknown>;
    } catch (error) {
      if (error instanceof GoogleServiceError && error.code === "SERVICE_AUTH_REQUIRED")
        throw error;
      throw new GoogleServiceError("SERVICE_TOKEN_EXCHANGE_FAILED");
    }
    const grant = {
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? previous?.refreshToken,
      expiresAt: this.#now() + (data.expires_in as number) * 1000,
      scope: (data.scope as string) ?? previous?.scope,
      service
    };
    if (!validGoogleServiceGrant(grant)) throw new GoogleServiceError("SERVICE_AUTH_INVALID_GRANT");
    return grant;
  }
}
