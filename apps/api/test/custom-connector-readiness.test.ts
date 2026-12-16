import { loadServerConfig } from "@cosmora/config";
import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { expect, it } from "vitest";
import Fastify from "fastify";
import { buildApp } from "../src/app.js";
import { BearerSessionIdentityResolver } from "../src/identity.js";
import { registerCustomConnectorReadiness } from "../src/integrations/custom-connector-readiness.js";

const url = "/api/v1/integrations/custom-readiness";

it("reports disabled runtimes on the actual default app without granting anonymous access", async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const identities = new IdentityStore(db.sqlite);
  identities.registerActor("owner-a", "owner-a", "owner");
  const token = identities.issueSession({
    ownerId: "owner-a",
    actorId: "owner-a",
    assurance: "multi_factor",
    ttlMs: 60_000
  }).token;
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test" }),
    database: db,
    identityStore: identities,
    identityResolver: new BearerSessionIdentityResolver(identities)
  });
  try {
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
    const response = await app.inject({
      method: "GET",
      url,
      headers: { authorization: `Bearer ${token}` }
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toEqual({
      format: "kosmora.custom-connector-readiness.v1",
      wiring: {
        draft_library: false,
        ai_builder: false,
        proposal_modes: false,
        http: false,
        oauth: false,
        mcp: false,
        catalog: false
      },
      external_execution_requires_confirmation: true,
      network_dispatched: false,
      live_verified: false
    });
  } finally {
    await app.close();
    db.close();
  }
});

it("reports wiring only, fences inactive owners and prevents OAuth without HTTP", async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const identities = new IdentityStore(db.sqlite);
  identities.registerActor("owner-a", "owner-a", "owner");
  const issued = identities.issueSession({
    ownerId: "owner-a",
    actorId: "owner-a",
    assurance: "multi_factor",
    ttlMs: 60_000
  });
  const identity = identities.resolveSession(issued.token)!;
  const app = Fastify();
  let active = true;
  registerCustomConnectorReadiness(
    app,
    { identityFor: () => identity, ownerActive: () => active },
    {
      draft_library: true,
      ai_builder: true,
      proposal_modes: true,
      http: false,
      oauth: true,
      mcp: true,
      catalog: true
    }
  );
  try {
    const response = await app.inject({ method: "GET", url });
    expect(response.json()).toMatchObject({
      wiring: { mcp: true, http: false, oauth: false },
      live_verified: false
    });
    expect(response.body).not.toContain(issued.token);
    active = false;
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(403);
  } finally {
    await app.close();
    db.close();
  }
});
