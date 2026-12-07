import { describe, expect, it } from "vitest";
import type { FastifyRequest } from "fastify";
import {
  googleButtonVisible,
  googleRegionGateFromEnv,
  readGoogleRegion,
  type GoogleRegionGate
} from "../src/google-region.js";

const gate: GoogleRegionGate = { header: "cf-ipcountry", denied: ["RU"] };
const req = (headers: Record<string, unknown>) => ({ headers }) as unknown as FastifyRequest;

describe("Google button region visibility", () => {
  it("hides the button only for Russia", () => {
    expect(googleButtonVisible(gate, req({ "cf-ipcountry": "RU" }))).toBe(false);
    expect(googleButtonVisible(gate, req({ "cf-ipcountry": "ru" }))).toBe(false);
  });

  it("shows the button to every other country, including VPN exit countries", () => {
    expect(googleButtonVisible(gate, req({ "cf-ipcountry": "DE" }))).toBe(true);
    expect(googleButtonVisible(gate, req({ "cf-ipcountry": "US" }))).toBe(true);
    expect(googleButtonVisible(gate, req({ "cf-ipcountry": "NL" }))).toBe(true);
  });

  it("shows the button when the region is unknown (no header or malformed)", () => {
    expect(googleButtonVisible(gate, req({}))).toBe(true);
    expect(googleButtonVisible(gate, req({ "cf-ipcountry": "RUS" }))).toBe(true);
    expect(googleButtonVisible(gate, req({ "cf-ipcountry": 7 }))).toBe(true);
    expect(readGoogleRegion(gate, req({}))).toBeNull();
  });

  it("never reads a spoofable client header", () => {
    expect(
      googleButtonVisible(gate, req({ "x-forwarded-country": "RU", "cf-ipcountry": "DE" }))
    ).toBe(true);
    expect(googleButtonVisible(gate, req({ "x-geo-country": "RU" }))).toBe(true);
  });

  it("reads a configured trusted header from env", () => {
    const fromEnv = googleRegionGateFromEnv({
      KOSMORA_GOOGLE_REGION_HEADER: "X-Geo-Country",
      KOSMORA_GOOGLE_DENIED_COUNTRIES: "RU, BY"
    });
    expect(fromEnv).toEqual({ header: "x-geo-country", denied: ["RU", "BY"] });
    expect(googleButtonVisible(fromEnv!, req({ "x-geo-country": "DE" }))).toBe(true);
    expect(googleButtonVisible(fromEnv!, req({ "x-geo-country": "BY" }))).toBe(false);
  });

  it("keeps the old behaviour when no trusted header is configured", () => {
    expect(googleRegionGateFromEnv({})).toBeNull();
    expect(googleRegionGateFromEnv({ KOSMORA_GOOGLE_REGION_HEADER: "bad header!" })).toBeNull();
  });
});
