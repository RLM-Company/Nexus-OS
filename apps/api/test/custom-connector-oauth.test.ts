import { createHash, randomUUID } from "node:crypto";
import { openDatabase, PolicyStore, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it, vi } from "vitest";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import type { executeCustomHttpsRequest } from "../src/integrations/custom-connector-https.js";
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
  customOAuthProfileDigest,
  refreshCustomOAuth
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

    const revokedSession = begin();
    let sessionCurrent = true;
    const context = () => {
      if (!sessionCurrent) throw Error("CUSTOM_SESSION_CHANGED");
    };
    const delayed = oauth.finish("owner-a", "session-a", "fixture", revokedSession, context);
    const denied = expect(delayed).rejects.toThrow("CUSTOM_SESSION_CHANGED");
    await Promise.resolve();
    sessionCurrent = false;
    release!();
    await denied;
    expect(grants.status(scope, "crm").grant?.generation).toBe(grant.generation);
    await expect(
      oauth.finish("owner-a", "session-a", "fixture", revokedSession, context)
    ).rejects.toThrow("CUSTOM_SESSION_CHANGED");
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

it("refreshes only after exact confirmation, rotates encrypted credentials and never retries unknown outcomes", async () => {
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
    const operation = draft.operations[0]!.id;
    const requirement = draft.operations[0]!.exact_auth!;
    if (requirement.kind !== "oauth2") throw Error("Bad fixture");
    const approved = configuredCustomOAuthProfiles(origin, {
      KOSMORA_CUSTOM_OAUTH_PROFILES_JSON: JSON.stringify([{ ...profile, allow_refresh: true }]),
      KOSMORA_CUSTOM_OAUTH_SECRET_FIXTURE: "fixture-client-secret"
    });
    let enabled = true;
    let now = Date.now();
    const grants = new CustomConnectorGrantStore(
      db.sqlite,
      drafts,
      new CustomCredentialCipher(Buffer.alloc(32, 1)),
      () => now,
      () => (enabled ? customOAuthProfileDigest(approved[0]!) : undefined)
    );
    const settings = {
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: [operation],
      lifetime_seconds: 3600,
      max_calls: 3,
      allow_refresh: true
    };
    const exchange = vi.fn<typeof exchangeCustomOAuth>(
      (_profile, _requirement, _code, _verifier, guard, _request, _now, retainRefresh) => {
        guard();
        expect(retainRefresh).toBe(true);
        return Promise.resolve({
          accessToken: "fixture-access-old",
          refreshToken: "fixture-refresh-old",
          expiresAt: now + 60_000,
          scope: ["contacts.read"]
        });
      }
    );
    let fail = false;
    const refresh = vi.fn<typeof refreshCustomOAuth>((_profile, _requirement, token, guard) => {
      guard();
      expect(token).toBe(fail ? "fixture-refresh-new" : "fixture-refresh-old");
      const row = db.sqlite
        .prepare(
          "SELECT oauth_refresh_ciphertext,credential_ciphertext,oauth_refresh_state FROM kosmora_custom_connector_grants"
        )
        .get();
      expect(row).toMatchObject({
        oauth_refresh_ciphertext: null,
        credential_ciphertext: null,
        oauth_refresh_state: "refreshing"
      });
      if (fail) return Promise.reject(Error("unknown fixture outcome"));
      return Promise.resolve({
        accessToken: "fixture-access-new",
        refreshToken: "fixture-refresh-new",
        expiresAt: now + 60_000,
        scope: ["contacts.read"]
      });
    });
    const oauth = new CustomConnectorOAuth(
      drafts,
      grants,
      approved,
      () => 1,
      () => enabled,
      exchange,
      () => now,
      refresh
    );
    const url = new URL(oauth.begin(scope, "crm", "session-a", settings).authorization_url);
    await oauth.finish(scope.ownerId, "session-a", "fixture", {
      state: url.searchParams.get("state")!,
      code: "fixture-code"
    });
    const grant = grants.status(scope, "crm").grant!;
    expect(grant).toMatchObject({ oauth_refresh_state: "ready", oauth_refresh_remaining: 24 });
    expect(grant.expires_at).toBe(now + 3_600_000);
    const policy = new PolicyStore(db.sqlite);
    const issued = new Date().toISOString();
    const p = policy.ensureProfile(project.id, issued)!;
    policy.updateProfile({
      projectId: project.id,
      baseLevel: "A5",
      overrides: [],
      expectedVersion: p.version,
      issuedAt: issued
    });
    const effect = vi.fn<typeof executeCustomHttpsRequest>((input) => {
      input.assertActive();
      expect(input.credential).toEqual({ kind: "bearer", value: "fixture-access-new" });
      return Promise.resolve({ status: 200, body: { fixture: true } });
    });
    const execution = new CustomConnectorExecution(
      grants,
      policy,
      () => false,
      effect,
      (s, id, revision, generation, op, guard) =>
        oauth.refreshIfNeeded(s, id, revision, generation, op, guard)
    );
    const base = {
      revision: 1,
      generation: grant.generation,
      operation_id: operation,
      arguments: {}
    };
    const plan = execution.plan(scope, "crm", base);
    const call = {
      ...base,
      request_id: randomUUID(),
      reviewed_plan_sha256: plan.reviewed_plan_sha256
    };
    now += 61_000;
    expect(await execution.invoke(scope, "crm", call)).toMatchObject({
      status: "WAITING_CONFIRMATION"
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(effect).not.toHaveBeenCalled();
    const approve = () => {
      const confirmation = policy.listConfirmations(project.id, "PENDING")[0]!;
      policy.decideConfirmation({
        confirmationId: confirmation.confirmation_id,
        challengeNonce: confirmation.challenge_nonce,
        decision: "approve",
        decidedBy: scope.ownerId,
        approvalMethod: "session",
        decidedAt: new Date().toISOString()
      });
    };
    approve();
    expect(await execution.invoke(scope, "crm", call)).toMatchObject({ status: "EXECUTED" });
    expect(await execution.invoke(scope, "crm", call)).toMatchObject({
      status: "EXECUTED",
      replayed: true
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(effect).toHaveBeenCalledTimes(1);
    expect(grants.status(scope, "crm").grant).toMatchObject({
      generation: grant.generation,
      calls_admitted: 1,
      oauth_refresh_remaining: 23,
      expires_at: grant.expires_at
    });
    expect(
      JSON.stringify(db.sqlite.prepare("SELECT * FROM kosmora_custom_connector_grants").all())
    ).not.toContain("fixture-refresh-new");
    enabled = false;
    expect(() => execution.plan(scope, "crm", base)).toThrow("CUSTOM_OAUTH_UNAVAILABLE");
    enabled = true;
    fail = true;
    now += 61_000;
    const next = { ...call, request_id: randomUUID() };
    expect(await execution.invoke(scope, "crm", next)).toMatchObject({
      status: "WAITING_CONFIRMATION"
    });
    approve();
    await expect(execution.invoke(scope, "crm", next)).rejects.toThrow("CUSTOM_OAUTH_UNAVAILABLE");
    expect(grants.status(scope, "crm")).toMatchObject({
      connected: false,
      grant: { oauth_refresh_state: "reauth_required", oauth_refresh_remaining: 0 }
    });
    await expect(execution.invoke(scope, "crm", next)).rejects.toThrow("CUSTOM_OAUTH_UNAVAILABLE");
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(effect).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});

it("uses the registered token endpoint and preserves scopes during refresh-token rotation", async () => {
  const requirement = compileCustomConnectorDraft(source).operations[0]!.exact_auth!;
  if (requirement.kind !== "oauth2") throw Error("Bad fixture");
  const approved = { ...profiles()[0]!, allowRefresh: true };
  let reply: Record<string, unknown> = {
    access_token: "fixture-access",
    refresh_token: "fixture-next",
    token_type: "Bearer",
    expires_in: 300,
    scope: "contacts.read"
  };
  const request = vi.fn<typeof requestPinnedPublicHttps>((url, init, guard) => {
    guard?.();
    expect(url instanceof Request ? url.url : url.toString()).toBe(profile.token);
    expect(init?.redirect).toBe("error");
    if (typeof init?.body !== "string") throw Error("Bad fixture request");
    const params = new URLSearchParams(init.body);
    expect(params.get("grant_type")).toBe("refresh_token");
    expect(params.get("refresh_token")).toBe("fixture-previous");
    expect(params.get("scope")).toBe("contacts.read");
    return Promise.resolve(Response.json(reply));
  });
  const call = () =>
    refreshCustomOAuth(
      approved,
      requirement,
      "fixture-previous",
      () => {},
      request,
      () => 1000
    );
  expect(await call()).toEqual({
    accessToken: "fixture-access",
    refreshToken: "fixture-next",
    expiresAt: 301000,
    scope: ["contacts.read"]
  });
  reply = { access_token: "fixture-access", token_type: "Bearer", expires_in: 300 };
  expect(await call()).toMatchObject({ refreshToken: "fixture-previous" });
  reply = { ...reply, refresh_token: null };
  await expect(call()).rejects.toThrow("CUSTOM_OAUTH_REAUTH_REQUIRED");
  reply = { ...reply, refresh_token: "fixture-next", scope: "contacts.read contacts.write" };
  await expect(call()).rejects.toThrow("CUSTOM_OAUTH_REAUTH_REQUIRED");
  await expect(
    refreshCustomOAuth(
      { ...approved, allowRefresh: false },
      requirement,
      "fixture-previous",
      () => {},
      request
    )
  ).rejects.toThrow("CUSTOM_OAUTH_REAUTH_REQUIRED");
  expect(request).toHaveBeenCalledTimes(4);
});

it("fences competing refresh claims and late results after revocation or replacement", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    const project = projects.createEmptyProject("fixture", "Fixture", "owner-a", "ACTIVE");
    const other = projects.createEmptyProject("other", "Other", "owner-b", "ACTIVE");
    const scope = { ownerId: "owner-a", projectId: project.id };
    const otherScope = { ownerId: "owner-b", projectId: other.id };
    const drafts = new CustomConnectorStore(db.sqlite);
    const draft = compileCustomConnectorDraft(source);
    drafts.save(scope, source, 0, draft.draft_sha256);
    drafts.save(otherScope, source, 0, draft.draft_sha256);
    const operation = draft.operations[0]!.id;
    const requirement = draft.operations[0]!.exact_auth!;
    if (requirement.kind !== "oauth2") throw Error("Bad fixture");
    const profileSha256 = customOAuthProfileDigest({ ...profiles()[0]!, allowRefresh: true });
    let now = Date.now();
    const grants = new CustomConnectorGrantStore(
      db.sqlite,
      drafts,
      new CustomCredentialCipher(Buffer.alloc(32, 1)),
      () => now,
      () => profileSha256
    );
    const connect = (owner: typeof scope, expectedGeneration: string | null) =>
      grants.connectOAuth(
        owner,
        "crm",
        {
          revision: 1,
          draft_sha256: draft.draft_sha256,
          operations: [operation],
          credential: { kind: "bearer", value: "fixture-access" },
          lifetime_seconds: 3600,
          max_calls: 2
        },
        {
          requirement,
          expiresAt: now + 60_000,
          expectedGeneration,
          profileSha256,
          refreshToken: "fixture-refresh"
        }
      ).grant!;
    const original = connect(scope, null);
    const unrelated = connect(otherScope, null);
    now += 61_000;
    expect(grants.claimRefresh(scope, "crm", 1, original.generation, operation)).toMatchObject({
      refreshToken: "fixture-refresh",
      profileSha256
    });
    expect(() => grants.claimRefresh(scope, "crm", 1, original.generation, operation)).toThrow(
      "CUSTOM_OAUTH_REAUTH_REQUIRED"
    );
    expect(() => grants.admit(scope, "crm", 1, original.generation, operation)).toThrow(
      "CUSTOM_OAUTH_REAUTH_REQUIRED"
    );
    expect(() => grants.claimRefresh(otherScope, "crm", 1, original.generation, operation)).toThrow(
      "CUSTOM_GRANT_CHANGED"
    );
    expect(grants.status(scope, "crm")).toMatchObject({
      connected: false,
      grant: { oauth_refresh_state: "refreshing", oauth_refresh_remaining: 23, calls_admitted: 0 }
    });
    grants.revoke(scope, "crm", original.generation);
    const replacement = connect(scope, null);
    const late = {
      accessToken: "fixture-late-access",
      refreshToken: "fixture-late-refresh",
      expiresAt: now + 60_000
    };
    expect(() =>
      grants.finishRefresh(scope, "crm", 1, original.generation, operation, late, profileSha256)
    ).toThrow("CUSTOM_GRANT_CHANGED");
    grants.failRefresh(scope, original.generation);
    expect(grants.status(scope, "crm").grant).toMatchObject({
      generation: replacement.generation,
      oauth_refresh_state: "ready",
      oauth_refresh_remaining: 24,
      calls_admitted: 0
    });
    expect(grants.status(otherScope, "crm").grant).toMatchObject({
      generation: unrelated.generation,
      oauth_refresh_state: "ready",
      oauth_refresh_remaining: 24,
      calls_admitted: 0
    });
    expect(grants.admit(scope, "crm", 1, replacement.generation, operation)).toEqual({
      kind: "bearer",
      value: "fixture-access"
    });
  } finally {
    db.close();
  }
});
