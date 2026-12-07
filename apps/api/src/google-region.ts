import type { FastifyRequest } from "fastify";

/** The Google button is hidden only for visitors whose IP is reported as
 * Russia by the trusted edge. Everyone else - including VPN users whose edge
 * reports a non-Russia country, and visitors with no country header - sees it.
 * This affects presentation only: signing in with an already linked Google
 * account is never blocked by this gate. */
export type GoogleRegionGate = {
  /** Header set by trusted reverse proxy, e.g. cf-ipcountry or x-geo-country. */
  header: string;
  /** ISO 3166-1 alpha-2 codes where the Google button is hidden. */
  denied: readonly string[];
};

export const readGoogleRegion = (
  gate: GoogleRegionGate,
  request: FastifyRequest
): string | null => {
  const value = request.headers[gate.header.toLowerCase()];
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
};

export const googleButtonVisible = (gate: GoogleRegionGate, request: FastifyRequest): boolean => {
  const country = readGoogleRegion(gate, request);
  if (!country) return true;
  return !gate.denied.includes(country);
};

/** Build a gate from deployment configuration. When no trusted header is
 * configured the button stays visible for everyone (previous behaviour). */
export const googleRegionGateFromEnv = (
  env: NodeJS.ProcessEnv = process.env
): GoogleRegionGate | null => {
  const header = env.KOSMORA_GOOGLE_REGION_HEADER?.trim().toLowerCase();
  if (!header || !/^[a-z0-9-]{1,40}$/.test(header)) return null;
  const denied = (env.KOSMORA_GOOGLE_DENIED_COUNTRIES ?? "RU")
    .split(",")
    .map((item) => item.trim().toUpperCase())
    .filter((item) => /^[A-Z]{2}$/.test(item));
  return { header, denied: denied.length ? denied : ["RU"] };
};
