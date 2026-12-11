import { loadServerConfig } from "@cosmora/config";
import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";

const config = loadServerConfig({ NODE_ENV: "test" });

describe("GET /api/v1/health", () => {
  it("reports API and database availability", async () => {
    const app = buildApp({ config, database: { ping: () => undefined } });
    const response = await app.inject({ method: "GET", url: "/api/v1/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      status: "ok",
      version: "0.1.0",
      database: "ok"
    });
    expect(response.json<{ timestamp: string }>().timestamp).toMatch(/Z$/);

    await app.close();
  });

  it("reports a secret-free model runtime status", async () => {
    const app = buildApp({ config, database: { ping: () => undefined } });
    const response = await app.inject({ method: "GET", url: "/api/v1/model-runtime" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      mode: "mock",
      provider: "mock",
      model: "manager",
      registry_version: null,
      credential_configured: false,
      fallback_to_mock: true,
      max_attempts_per_route: 2,
      max_output_tokens: 1200
    });
    expect(response.body).not.toContain("API_KEY");

    await app.close();
  });

  it("returns 503 when the database is unavailable", async () => {
    const app = buildApp({
      config,
      database: {
        ping: () => {
          throw new Error("unavailable");
        }
      }
    });
    const response = await app.inject({ method: "GET", url: "/api/v1/health" });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ status: "degraded", database: "error" });

    await app.close();
  });
});

it("reports Studio provider configuration without claiming that a model or image ran", async () => {
  const app = buildApp({ config, database: { ping: () => undefined } });
  try {
    const response = await app.inject("/api/v1/studio/provider-status");
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toMatchObject({
      text: { configured: false, reason: "FIXTURE_ONLY" },
      vision: { configured: false, reason: "FIXTURE_ONLY" },
      search: { configured: false },
      image: { ready: false, reason: "MEDIA_UNAVAILABLE" },
      live_probe_performed: false
    });
    expect(response.body).not.toContain("API_KEY");
  } finally {
    await app.close();
  }
});
