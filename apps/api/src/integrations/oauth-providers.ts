import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { readBoundedDriveBody } from "../cloud-storage/google-drive.js";
import type { ServiceId } from "../service-integrations.js";
import { validOAuthGrant, type OAuthGrant } from "./oauth-store.js";

export type OAuthProvider = {
  id: "google" | "microsoft" | "slack" | "notion";
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorize: string;
  token: string;
  pkce: boolean;
};
const presets = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    pkce: true
  },
  microsoft: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    pkce: true
  },
  slack: {
    authorize: "https://slack.com/oauth/v2/authorize",
    token: "https://slack.com/api/oauth.v2.access",
    pkce: true
  },
  notion: {
    authorize: "https://api.notion.com/v1/oauth/authorize",
    token: "https://api.notion.com/v1/oauth/token",
    pkce: false
  }
} as const;
export const serviceProvider = (service: ServiceId): OAuthProvider["id"] | undefined =>
  service === "gmail" || service === "google-calendar" || service === "google-tasks"
    ? "google"
    : service === "outlook-mail" || service === "outlook-calendar" || service === "microsoft-teams"
      ? "microsoft"
      : service === "slack" || service === "notion"
        ? service
        : undefined;
const requiredScopes = (service: ServiceId): string[] =>
  ({
    gmail: ["https://www.googleapis.com/auth/gmail.readonly"],
    "google-tasks": ["https://www.googleapis.com/auth/tasks.readonly"],
    "microsoft-teams": ["Team.ReadBasic.All"],
    linear: [],
    "github-projects": [],
    dropbox: [],
    "telegram-bot": [],
    "google-calendar": ["https://www.googleapis.com/auth/calendar.readonly"],
    "outlook-mail": ["Mail.Read"],
    "outlook-calendar": ["Calendars.Read"],
    slack: ["search:read"],
    notion: []
  })[service];
export const serviceWriteScope = (service: ServiceId) =>
  service === "gmail"
    ? "https://www.googleapis.com/auth/gmail.modify"
    : service === "google-calendar"
      ? "https://www.googleapis.com/auth/calendar.events.owned"
      : undefined;
const scopesFor = (service: ServiceId, write: boolean) => {
  const scope = write ? serviceWriteScope(service) : undefined;
  return scope ? [scope] : requiredScopes(service);
};
const requestedScopes = (service: ServiceId, write: boolean) => [
  ...scopesFor(service, write),
  ...(serviceProvider(service) === "microsoft" ? ["offline_access"] : [])
];
export function configuredOAuthProviders(origin: string, env: NodeJS.ProcessEnv): OAuthProvider[] {
  let base: URL;
  try {
    base = new URL(origin);
  } catch {
    return [];
  }
  if (
    base.protocol !== "https:" ||
    base.username ||
    base.password ||
    base.pathname !== "/" ||
    base.search ||
    base.hash ||
    base.port ||
    isIP(base.hostname.replace(/^\[|\]$/gu, "")) ||
    !base.hostname.includes(".")
  )
    return [];
  return (Object.keys(presets) as OAuthProvider["id"][]).flatMap((id) => {
    const clientId = env[`KOSMORA_INTEGRATION_${id.toUpperCase()}_CLIENT_ID`],
      clientSecret = env[`KOSMORA_INTEGRATION_${id.toUpperCase()}_CLIENT_SECRET`];
    if (
      !clientId ||
      !clientSecret ||
      clientId.length > 512 ||
      clientSecret.length > 4096 ||
      /[\p{Cc}]/u.test(clientId + clientSecret) ||
      (id === "slack" && env.KOSMORA_INTEGRATION_SLACK_PKCE !== "1")
    )
      return [];
    return [
      {
        id,
        ...presets[id],
        clientId,
        clientSecret,
        redirectUri: `${base.origin}/api/v1/integrations/oauth/${id}/callback`
      }
    ];
  });
}
export function authorizationUrl(
  provider: OAuthProvider,
  service: ServiceId,
  state: string,
  verifier: string,
  write = false
) {
  if (serviceProvider(service) !== provider.id) throw Error("SERVICE_OAUTH_UNAVAILABLE");
  const target = new URL(provider.authorize);
  target.search = new URLSearchParams({
    client_id: provider.clientId,
    redirect_uri: provider.redirectUri,
    response_type: "code",
    state,
    ...(provider.pkce
      ? {
          code_challenge: createHash("sha256").update(verifier).digest("base64url"),
          code_challenge_method: "S256"
        }
      : {})
  }).toString();
  if (provider.id === "google") {
    target.searchParams.set("scope", requestedScopes(service, write).join(" "));
    target.searchParams.set("access_type", "offline");
    target.searchParams.set("prompt", "consent");
    target.searchParams.set("include_granted_scopes", "false");
  } else if (provider.id === "microsoft") {
    target.searchParams.set("scope", requestedScopes(service, write).join(" "));
    target.searchParams.set("response_mode", "query");
  } else if (provider.id === "slack") target.searchParams.set("user_scope", "search:read");
  else target.searchParams.set("owner", "user");
  return target.href;
}
export async function exchangeOAuth(
  provider: OAuthProvider,
  service: ServiceId,
  fields: { code: string; verifier: string } | { refreshToken: string },
  request: typeof fetch = fetch,
  now = Date.now,
  previous?: OAuthGrant,
  write = previous?.scope.some((scope) => scope === serviceWriteScope(service)) ?? false
): Promise<OAuthGrant> {
  if (serviceProvider(service) !== provider.id) throw Error("SERVICE_OAUTH_UNAVAILABLE");
  const refreshing = "refreshToken" in fields;
  const values: Record<string, string> = refreshing
    ? { grant_type: "refresh_token", refresh_token: fields.refreshToken }
    : {
        grant_type: "authorization_code",
        code: fields.code,
        redirect_uri: provider.redirectUri,
        ...(provider.pkce ? { code_verifier: fields.verifier } : {})
      };
  const basic = provider.id === "notion";
  if (!basic) {
    values.client_id = provider.clientId;
    // Our redirects are HTTPS web callbacks. Slack omits the secret for the
    // PKCE code exchange; its desktop-only refresh exemption does not apply here.
    if (provider.id !== "slack" || refreshing) values.client_secret = provider.clientSecret;
  }
  if (provider.id === "microsoft") values.scope = requestedScopes(service, write).join(" ");
  let data: Record<string, unknown>;
  try {
    const response = await request(provider.token, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "content-type": basic ? "application/json" : "application/x-www-form-urlencoded",
        accept: "application/json",
        ...(basic
          ? {
              authorization: `Basic ${Buffer.from(provider.clientId + ":" + provider.clientSecret).toString("base64")}`
            }
          : {})
      },
      body: basic ? JSON.stringify(values) : new URLSearchParams(values)
    });
    if (!response.ok || response.redirected) {
      await response.body?.cancel();
      throw Error();
    }
    const value: unknown = JSON.parse(
      (await readBoundedDriveBody(response, 32_768)).toString("utf8")
    );
    if (!value || typeof value !== "object" || Array.isArray(value)) throw Error();
    data = value as Record<string, unknown>;
  } catch {
    throw Error("SERVICE_TOKEN_EXCHANGE_FAILED");
  }
  if (provider.id === "slack") {
    if (data.ok !== true) throw Error("SERVICE_TOKEN_EXCHANGE_FAILED");
    if (!refreshing) {
      if (
        !data.authed_user ||
        typeof data.authed_user !== "object" ||
        Array.isArray(data.authed_user)
      )
        throw Error("SERVICE_INVALID_GRANT");
      data = data.authed_user as Record<string, unknown>;
    }
  }
  const rawScope = data.scope ?? (refreshing ? previous?.scope.join(" ") : undefined);
  const scope =
    provider.id === "notion"
      ? []
      : typeof rawScope === "string"
        ? rawScope
            .split(/[ ,]+/u)
            .filter(Boolean)
            .map((item) => item.replace(/^https:\/\/graph\.microsoft\.com\//u, ""))
        : [];
  const allowed = requestedScopes(service, write);
  if (
    scopesFor(service, write).some((item) => !scope.includes(item)) ||
    scope.some((item) => !allowed.includes(item))
  )
    throw Error("SERVICE_SCOPE_MISMATCH");
  if (
    provider.id !== "notion" &&
    (typeof data.token_type !== "string" ||
      data.token_type.toLowerCase() !== (provider.id === "slack" ? "user" : "bearer"))
  )
    throw Error("SERVICE_INVALID_GRANT");
  const seconds = data.expires_in;
  if (
    seconds !== undefined &&
    (!Number.isSafeInteger(seconds) || Number(seconds) <= 0 || Number(seconds) > 31_536_000)
  )
    throw Error("SERVICE_INVALID_GRANT");
  if (seconds === undefined && ["google", "microsoft"].includes(provider.id))
    throw Error("SERVICE_INVALID_GRANT");
  const grant = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? previous?.refreshToken,
    expiresAt: seconds === undefined ? null : now() + Number(seconds) * 1000,
    scope
  };
  if (!validOAuthGrant(grant)) throw Error("SERVICE_INVALID_GRANT");
  return grant;
}
