import { DriveStorageError } from "./google-drive.js";

/**
 * Real Google Mail (Gmail API v1) and Calendar (Calendar API v3) services.
 * OAuth/PKCE pattern follows GoogleDriveAuthorization; the same Google client
 * infra is reused with per-service minimal scopes. Tokens live only in the
 * encrypted owner-bound server store — never in descriptors, journals, HTTP
 * responses or model context.
 */
export const GMAIL_API_ORIGIN = "https://gmail.googleapis.com";
export const CALENDAR_API_ORIGIN = "https://www.googleapis.com";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOKE_ENDPOINT = "https://oauth2.googleapis.com/revoke";

/** Minimal scope pairs pinned here; never extend per-request. */
export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/gmail.readonly"
] as const;
export const CALENDAR_SCOPES = ["https://www.googleapis.com/auth/calendar.events"] as const;

export type GoogleServiceKind = "gmail" | "calendar";

export const GOOGLE_SERVICE_KINDS = ["gmail", "calendar"] as const;

export type GoogleMailCalendarGrant = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** Exact ordered scope string Google returned; one grant per service. */
  scope: string;
  service: GoogleServiceKind;
};

const tokenValue = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9._~+/-]{1,8190}={0,2}$/.test(v);

const scopeList = (value: string, service: GoogleServiceKind): boolean => {
  const granted = value.split(" ").filter(Boolean);
  const required = service === "gmail" ? GMAIL_SCOPES : CALENDAR_SCOPES;
  return required.every((scope) => granted.includes(scope));
};

export function validGoogleServiceGrant(v: unknown): v is GoogleMailCalendarGrant {
  if (!v || typeof v !== "object") return false;
  const g = v as Partial<GoogleMailCalendarGrant>;
  return (
    (g.service === "gmail" || g.service === "calendar") &&
    tokenValue(g.accessToken) &&
    tokenValue(g.refreshToken) &&
    typeof g.scope === "string" &&
    g.scope.length <= 1024 &&
    scopeList(g.scope, g.service) &&
    Number.isSafeInteger(g.expiresAt) &&
    (g.expiresAt as number) > 0
  );
}

export function asServiceKind(value: string): GoogleServiceKind | null {
  return value === "gmail" || value === "calendar" ? value : null;
}

export class GoogleServiceError extends DriveStorageError {
  constructor(code: string) {
    super(code);
    this.name = "GoogleServiceError";
  }
}

/** Bounded body read shared by service transports; provider bodies never reach callers. */
export async function readBoundedServiceBody(response: Response, limit = 262_144): Promise<Buffer> {
  const length = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(length) && length > limit)
    throw new GoogleServiceError("SERVICE_RESPONSE_TOO_LARGE");
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new GoogleServiceError("SERVICE_RESPONSE_TOO_LARGE");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
