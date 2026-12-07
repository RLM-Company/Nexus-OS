import type { FastifyRequest } from "fastify";

/** Google sign-up is only offered outside Russia. Country must come from a
 * trusted edge/proxy header; a client-supplied header is never trusted.
 * Unknown country fails closed: the caller can still register by email. */
export type GoogleRegionGate = {
  /** Header set by trusted reverse proxy, e.g. cf-ipcountry or x-geo-country. */
  header: string;
  /** ISO 3166-1 alpha-2 codes where Google registration is forbidden. */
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

export const googleRegistrationAllowed = (
  gate: GoogleRegionGate,
  request: FastifyRequest
): boolean => {
  const country = readGoogleRegion(gate, request);
  if (!country) return false;
  return !gate.denied.includes(country);
};

/** Build a gate from deployment configuration. Without an explicit trusted
 * header the gate stays closed rather than trusting x-forwarded-* from users. */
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
