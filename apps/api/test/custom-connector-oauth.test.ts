import { createHash } from "node:crypto";
import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it, vi } from "vitest";
import type { requestPinnedPublicHttps } from "../src/mcp-transport.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import {
  CustomConnectorOAuth,
  configuredCustomOAuthProfiles,
  exchangeCustomOAuth,
  matchingCustomOAuthProfile,
  customOAuthProfileDigest
} from "../src/integrations/custom-connector-oauth.js";
import {
  exportCustomConnectorPackage,
  previewCustomConnectorPackage
} from "../src/integrations/custom-connector-package.js";

const origin = "https://kosmora.example.com";
const profile = {
  id: "fixture",
  resource: "https://api.example.com",
  authorize: "https://auth.example.com/authorize",
  token: "https://auth.example.com/token",
  client_id: "fixture-client",
  client_secret_env: "KOSMORA_CUSTOM_OAUTH_SECRET_FIXTURE",
  scopes: ["contacts.read"]
};
const profiles = () =>
  configuredCustomOAuthProfiles(origin, {
    KOSMORA_CUSTOM_OAUTH_PROFILES_JSON: JSON.stringify([profile]),
    KOSMORA_CUSTOM_OAUTH_SECRET_FIXTURE: "fixture-client-secret"
  });
const source = {
  connectorId: "crm",
  baseUrl: profile.resource,
  document: JSON.stringify({
    openapi: "3.0.3",
    components: {
      securitySchemes: {
        oauth: {
          type: "oauth2",
          flows: {
            authorizationCode: {
              authorizationUrl: profile.authorize,
              tokenUrl: profile.token,
              scopes: { "contacts.read": "Read contacts" }
            }
          }
        }
      }
    },
    security: [{ oauth: ["contacts.read"] }],
    paths: { "/contacts": { get: {} } }
  })
};

it("compiles exact authorization-code OAuth and exports only inert declarations", () => {
  const draft = compileCustomConnectorDraft(source);
  expect(draft.operations[0]?.exact_auth).toEqual({
    kind: "oauth2",
    authorization_url: profile.authorize,
    token_url: profile.token,
    scopes: ["contacts.read"]
  });
  const pkg = exportCustomConnectorPackage(draft);
  expect(previewCustomConnectorPackage(JSON.stringify(pkg)).draft.operations).toEqual(
    draft.operations
  );
  expect(profiles()).toHaveLength(1);
  expect(
    configuredCustomOAuthProfiles(origin, {
      KOSMORA_CUSTOM_OAUTH_PROFILES_JSON: JSON.stringify([
        { ...profile, token: "https://127.0.0.1/token" }
      ]),
      KOSMORA_CUSTOM_OAUTH_SECRET_FIXTURE: "fixture"
    })
  ).toEqual([]);
});

it("exchanges code with S256 verifier and exact scope, rejects unexpected privileges and never retains refresh tokens", async () => {
  const requirement = compileCustomConnectorDraft(source).operations[0]!.exact_auth!;
  if (requirement.kind !== "oauth2") throw Error("Bad fixture");
  const approved = profiles()[0]!;
  let returnedScope = "contacts.read";
  const request = vi.fn<typeof requestPinnedPublicHttps>((url, init, guard) => {
    guard?.();
    expect(url).toEqual(new URL(profile.token));
    expect(init?.redirect).toBe("error");
    expect(typeof init?.body).toBe("string");
    if (typeof init?.body !== "string") throw Error("Bad request");
    const values = new URLSearchParams(init.body);
    expect(values.get("code_verifier")).toBe("v".repeat(43));
    expect(values.get("client_secret")).toBe("fixture-client-secret");
    expect(values.get("redirect_uri")).toBe(
      origin + "/api/v1/integrations/custom-oauth/fixture/callback"
    );
    return Promise.resolve(
      Response.json({
        access_token: "fixture-access-token",
        refresh_token: "fixture-refresh-token",
        token_type: "Bearer",
        expires_in: 300,
        scope: returnedScope
      })
    );
  });
  const grant = await exchangeCustomOAuth(
    approved,
    requirement,
    "fixture-code",
    "v".repeat(43),
    () => {},
    request,
    () => 1000
  );
  expect(grant).toEqual({
    accessToken: "fixture-access-token",
    expiresAt: 301000,
    scope: ["contacts.read"]
  });
  returnedScope += " contacts.write";
  await expect(
    exchangeCustomOAuth(approved, requirement, "fixture-code", "v".repeat(43), () => {}, request)
  ).rejects.toThrow("CUSTOM_OAUTH_EXCHANGE_FAILED");
});

it("binds state to the owner, session and profile, consumes it once and fences late exchange after cancellation", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const project = new ProjectStore(db.sqlite).createEmptyProject(
      "fixture",
      "Fixture",
      "owner-a",
      "ACTIVE"
    );
    const scope = { ownerId: "owner-a", projectId: project.id };
    const drafts = new CustomConnectorStore(db.sqlite);
    const draft = compileCustomConnectorDraft(source);
    drafts.save(scope, source, 0, draft.draft_sha256);
    let now = 1000000;
    const grants = new CustomConnectorGrantStore(
      db.sqlite,
      drafts,
      new CustomCredentialCipher(Buffer.alloc(32, 1)),
      () => now,
      (draft, operation) => {
        const profile = matchingCustomOAuthProfile(profiles(), draft, operation);
        return profile ? customOAuthProfileDigest(profile) : undefined;
      }
    );
    const settings = {
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: [draft.operations[0]!.id],
      lifetime_seconds: 3600,
      max_calls: 1
    };
    expect(() =>
      grants.connect(scope, "crm", {
        ...settings,
        credential: { kind: "bearer", value: "manual-token" }
      })
    ).toThrow("CUSTOM_OAUTH_REQUIRED");
    let challenge = "";
    let release: (() => void) | undefined;
    let paused = false;
    const exchange = vi.fn<typeof exchangeCustomOAuth>(
      async (_profile, _requirement, _code, verifier, guard) => {
        guard();
        expect(createHash("sha256").update(verifier).digest("base64url")).toBe(challenge);
        if (paused)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        return {
          accessToken: "fixture-access-token",
          expiresAt: now + 300000,
          scope: ["contacts.read"]
        };
      }
    );
    let epoch = 0;
    const oauth = new CustomConnectorOAuth(
      drafts,
      grants,
      profiles(),
      () => epoch,
      () => true,
      exchange,
      () => now
    );
    const begin = () => {
      const url = new URL(oauth.begin(scope, "crm", "session-a", settings).authorization_url);
      expect(url.origin).toBe("https://auth.example.com");
      expect(url.searchParams.get("scope")).toBe("contacts.read");
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(url.href).not.toContain("fixture-client-secret");
      challenge = url.searchParams.get("code_challenge")!;
      return { state: url.searchParams.get("state")!, code: "fixture-code" };
    };
    const first = begin();
    await expect(oauth.finish("owner-b", "session-a", "fixture", first)).rejects.toThrow(
      "CUSTOM_OAUTH_CHANGED"
    );
    await expect(oauth.finish("owner-a", "session-b", "fixture", first)).rejects.toThrow(
      "CUSTOM_OAUTH_CHANGED"
    );
    await expect(oauth.finish("owner-a", "session-a", "other", first)).rejects.toThrow(
      "CUSTOM_OAUTH_CHANGED"
    );
    expect(exchange).not.toHaveBeenCalled();
    await expect(oauth.finish("owner-a", "session-a", "fixture", first)).resolves.toMatchObject({
      status: "connected"
    });
    await expect(oauth.finish("owner-a", "session-a", "fixture", first)).rejects.toThrow(
      "CUSTOM_OAUTH_CHANGED"
    );
    const grant = grants.status(scope, "crm").grant!;
    expect(grant.expires_at).toBe(now + 300000);
    expect(JSON.stringify(grant)).not.toContain("fixture-access-token");
    expect(
      JSON.stringify(db.sqlite.prepare("SELECT * FROM kosmora_custom_connector_grants").all())
    ).not.toContain("fixture-access-token");
    paused = true;
    const second = begin();
    const finishing = oauth.finish("owner-a", "session-a", "fixture", second);
    const rejected = expect(finishing).rejects.toThrow("CUSTOM_OAUTH_CHANGED");
    await Promise.resolve();
    oauth.cancel(scope, "crm");
    release!();
    await rejected;
    expect(grants.status(scope, "crm").grant?.generation).toBe(grant.generation);
    const third = begin();
    epoch++;
    await expect(oauth.finish("owner-a", "session-a", "fixture", third)).rejects.toThrow(
      "CUSTOM_OAUTH_CHANGED"
    );
    const expired = begin();
    now += 600001;
    await expect(oauth.finish("owner-a", "session-a", "fixture", expired)).rejects.toThrow(
      "CUSTOM_OAUTH_CHANGED"
    );
    await oauth.quiesce("owner-a");
  } finally {
    db.close();
  }
});
