import { randomUUID } from "node:crypto";
import { loadServerConfig } from "@cosmora/config";
import {
  EmergencyStopStore,
  IdentityStore,
  openDatabase,
  PolicyStore,
  ProjectStore,
  runMigrations
} from "@cosmora/db";
import { expect, it, vi } from "vitest";
import { buildApp } from "../src/app.js";
import { BearerSessionIdentityResolver } from "../src/identity.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import type { executeCustomHttpsRequest } from "../src/integrations/custom-connector-https.js";

it("rehearses two isolated beta owners and revocation during a confirmed HTTP call", async () => {
  const database = openDatabase(":memory:");
  await runMigrations(database);
  const identityStore = new IdentityStore(database.sqlite);
  const projects = new ProjectStore(database.sqlite);
  const stop = new EmergencyStopStore(database.sqlite);
  const policy = new PolicyStore(database.sqlite);
  const drafts = new CustomConnectorStore(database.sqlite);
  const grants = new CustomConnectorGrantStore(
    database.sqlite,
    drafts,
    new CustomCredentialCipher(Buffer.alloc(32, 1))
  );
  for (const ownerId of ["owner-a", "owner-b"])
    identityStore.registerActor(ownerId, ownerId, "owner");
  const session = (ownerId: string, assurance: "multi_factor" | "single_factor" = "multi_factor") =>
    identityStore.issueSession({ ownerId, actorId: ownerId, assurance, ttlMs: 120000 });
  const a = session("owner-a");
  const aOther = session("owner-a");
  const b = session("owner-b");
  const weak = session("owner-a", "single_factor");
  const p = projects.createEmptyProject("fixture-a", "Fixture A", "owner-a", "ACTIVE");
  const q = projects.createEmptyProject("fixture-b", "Fixture B", "owner-b", "ACTIVE");
  const scope = { ownerId: "owner-a", projectId: p.id };
  const source = {
    connectorId: "fixture",
    baseUrl: "https://api.example.com",
    document: JSON.stringify({ openapi: "3.0.3", paths: { "/contacts": { post: {} } } })
  };
  const draft = compileCustomConnectorDraft(source);
  drafts.save(scope, source, 0, draft.draft_sha256);
  const operation = draft.operations[0]!.id;
  const grant = grants.connect(scope, "fixture", {
    revision: 1,
    draft_sha256: draft.draft_sha256,
    operations: [operation],
    credential: null,
    lifetime_seconds: 600,
    max_calls: 2
  }).grant!;
  const now = new Date().toISOString();
  const profile = policy.ensureProfile(p.id, now)!;
  policy.updateProfile({
    projectId: p.id,
    baseLevel: "A5",
    overrides: [],
    expectedVersion: profile.version,
    issuedAt: now
  });
  let entered!: () => void;
  let resume!: () => void;
  const enteredPromise = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const pause = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const effect = vi.fn<typeof executeCustomHttpsRequest>(async (input) => {
    input.assertActive();
    entered();
    await pause;
    return { status: 200, body: { value: "private-synthetic-result" } };
  });
  const execution = new CustomConnectorExecution(
    grants,
    policy,
    (owned) => Boolean(stop.getBlockingStop(owned.projectId, owned.ownerId)),
    effect
  );
  const origin = "https://kosmora.example";
  // Exercise production auth wiring, but the only transport is the local fixture.
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "production", WEB_ORIGIN: origin, LOG_LEVEL: "error" }),
    database,
    identityStore,
    identityResolver: new BearerSessionIdentityResolver(identityStore),
    projectStore: projects,
    policyStore: policy,
    emergencyStopStore: stop,
    customConnectorStore: drafts,
    customConnectorRuntime: { grants, execution }
  });
  const url = "/api/v1/projects/" + p.id + "/integrations/custom/fixture";
  const headers = (token: string) => ({
    authorization: "Bearer " + token,
    origin,
    "x-kosmora-integration-consent": "explicit"
  });
  const input = {
    revision: 1,
    generation: grant.generation,
    operation_id: operation,
    arguments: {}
  };
  try {
    expect((await app.inject({ url: url + "/grant" })).statusCode).toBe(401);
    expect((await app.inject({ url: url + "/grant", headers: headers(b.token) })).statusCode).toBe(
      404
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/call-preview",
          headers: headers(weak.token),
          payload: input
        })
      ).statusCode
    ).toBe(403);
    const preview = await app.inject({
      method: "POST",
      url: url + "/call-preview",
      headers: headers(a.token),
      payload: input
    });
    expect(preview.statusCode, preview.body).toBe(200);
    const call = {
      ...input,
      request_id: randomUUID(),
      reviewed_plan_sha256: preview.json<{ reviewed_plan_sha256: string }>().reviewed_plan_sha256
    };
    const invoke = (token: string) =>
      app.inject({ method: "POST", url: url + "/call", headers: headers(token), payload: call });
    const waiting = await invoke(a.token);
    expect(waiting.json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
    expect(effect).not.toHaveBeenCalled();
    const confirmation = policy.listConfirmations(p.id, "PENDING")[0]!;
    expect(
      policy.decideConfirmation({
        confirmationId: confirmation.confirmation_id,
        challengeNonce: confirmation.challenge_nonce,
        decision: "approve",
        decidedBy: "owner-a",
        approvalMethod: "session",
        decidedAt: new Date().toISOString()
      }).status
    ).toBe("APPROVED");
    const running = invoke(a.token);
    await Promise.race([
      enteredPromise,
      running.then((response) => {
        throw Error("Dispatch did not start: " + response.statusCode);
      })
    ]);
    const revokeUrl = "/api/v1/identity/sessions/" + a.session.session_id + "/revoke";
    const revoke = (token: string) =>
      app.inject({
        method: "POST",
        url: revokeUrl,
        headers: headers(token),
        payload: { reason: "Synthetic beta revocation" }
      });
    expect((await revoke(b.token)).statusCode).toBe(404);
    expect((await revoke(aOther.token)).statusCode).toBe(200);
    resume();
    const denied = await running;
    expect(denied.statusCode).toBe(409);
    expect(denied.json()).toMatchObject({ error: { code: "CUSTOM_SESSION_CHANGED" } });
    expect(denied.body).not.toContain("private-synthetic-result");
    expect((await invoke(a.token)).statusCode).toBe(401);
    const replay = await invoke(aOther.token);
    expect(replay.body).not.toContain("private-synthetic-result");
    expect(effect).toHaveBeenCalledTimes(1);
    expect(grants.status(scope, "fixture").grant?.calls_admitted).toBe(1);
    vi.spyOn(execution, "transportReady").mockReturnValue(false);
    expect(
      (await app.inject({ url: url + "/grant", headers: headers(aOther.token) })).statusCode
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/grant",
          headers: headers(aOther.token),
          payload: {
            revision: 1,
            draft_sha256: draft.draft_sha256,
            operations: [operation],
            credential: null,
            lifetime_seconds: 600,
            max_calls: 2
          }
        })
      ).statusCode
    ).toBe(503);
    expect(
      (
        await app.inject({
          method: "POST",
          url: url + "/grant/revoke",
          headers: headers(aOther.token),
          payload: { generation: grant.generation }
        })
      ).statusCode
    ).toBe(200);
    expect(grants.status(scope, "fixture").connected).toBe(false);
    expect(
      (
        await app.inject({
          url: "/api/v1/projects/" + q.id + "/integrations/custom",
          headers: headers(b.token)
        })
      ).json()
    ).toEqual({ items: [] });
    expect(
      JSON.stringify(database.sqlite.prepare("SELECT * FROM policy_operations").all())
    ).not.toContain("private-synthetic-result");
  } finally {
    resume();
    await app.close();
    database.close();
  }
});
