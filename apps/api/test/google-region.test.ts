import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import {
  googleRegionGateFromEnv,
  googleRegistrationAllowed,
  readGoogleRegion,
  type GoogleRegionGate
} from "../src/google-region.js";

const gate: GoogleRegionGate = { header: "cf-ipcountry", denied: ["RU"] };
const req = (headers: Record<string, unknown>) => ({ headers }) as unknown as FastifyRequest;

describe("Google sign-up region gate", () => {
  it("allows a known non-Russia country", () => {
    expect(googleRegistrationAllowed(gate, req({ "cf-ipcountry": "DE" }))).toBe(true);
    expect(googleRegistrationAllowed(gate, req({ "cf-ipcountry": " us " }))).toBe(true);
  });

  it("denies Russia including lowercase", () => {
    expect(googleRegistrationAllowed(gate, req({ "cf-ipcountry": "RU" }))).toBe(false);
    expect(googleRegistrationAllowed(gate, req({ "cf-ipcountry": "ru" }))).toBe(false);
  });

  it("fails closed when the trusted header is missing or malformed", () => {
    expect(googleRegistrationAllowed(gate, req({}))).toBe(false);
    expect(googleRegistrationAllowed(gate, req({ "cf-ipcountry": "RUS" }))).toBe(false);
    expect(googleRegistrationAllowed(gate, req({ "cf-ipcountry": 7 }))).toBe(false);
    expect(readGoogleRegion(gate, req({}))).toBeNull();
  });

  it("never trusts a different header a client might spoof", () => {
    expect(
      googleRegistrationAllowed(gate, req({ "x-forwarded-country": "DE", "cf-ipcountry": "RU" }))
    ).toBe(false);
    expect(googleRegistrationAllowed(gate, req({ "x-geo-country": "DE" }))).toBe(false);
  });

  it("reads a configured trusted header from env", () => {
    const fromEnv = googleRegionGateFromEnv({
      KOSMORA_GOOGLE_REGION_HEADER: "X-Geo-Country",
      KOSMORA_GOOGLE_DENIED_COUNTRIES: "RU, BY"
    });
    expect(fromEnv).toEqual({ header: "x-geo-country", denied: ["RU", "BY"] });
    expect(googleRegistrationAllowed(fromEnv!, req({ "x-geo-country": "DE" }))).toBe(true);
    expect(googleRegistrationAllowed(fromEnv!, req({ "x-geo-country": "BY" }))).toBe(false);
  });

  it("requires an explicitly trusted header and rejects invalid config", () => {
    expect(googleRegionGateFromEnv({})).toBeNull();
    expect(googleRegionGateFromEnv({ KOSMORA_GOOGLE_REGION_HEADER: "bad header!" })).toBeNull();
    expect(
      googleRegionGateFromEnv({
        KOSMORA_GOOGLE_REGION_HEADER: "cf-ipcountry",
        KOSMORA_GOOGLE_DENIED_COUNTRIES: "invalid, XX"
      })
    ).toEqual({ header: "cf-ipcountry", denied: ["XX"] });
  });
});
