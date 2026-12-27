import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { openDatabase, runMigrations, PolicyStore, ProjectStore } from "@cosmora/db";
import { it, expect } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { CustomConnectorHandoff } from "../src/integrations/custom-connector-handoff.js";
import { registerCustomConnectorModeRoutes } from "../src/integrations/custom-connector-mode-routes.js";

const ownerId = "owner-orders";
const origin = "https://app.example.com";
const headers = { origin, "x-kosmora-integration-consent": "explicit" };
const base = "https://inventory.example.com";
const document = JSON.stringify({
  openapi: "3.0.3",
  paths: {
    "/orders/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      get: {},
      patch: {
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["lines", "assignee"],
                properties: {
                  assignee: { type: "string" },
                  lines: {
                    type: "array",
                    items: {
                      type: "object",
                      additionalProperties: false,
                      required: ["sku", "qty"],
                      properties: { sku: { type: "string" }, qty: { type: "integer" } }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
});

it.each(["matching", "ignored", "lost", "revoked", "write-only"] as const)(
  "reconciles an order through an independent approved GET (%s)",
  async (scenario) => {
    const db = openDatabase(":memory:");
    const server = Fastify();
    try {
      await runMigrations(db);
      const projects = new ProjectStore(db.sqlite);
      const projectId = projects.createEmptyProject("fixture", "Orders", ownerId, "ACTIVE").id;
      const scope = { ownerId, projectId };
      const source = { connectorId: "inventory", baseUrl: base, document };
      const draft = compileCustomConnectorDraft(source);
      const write = draft.operations.find((op) => op.method === "PATCH")!.id;
      const read = draft.operations.find((op) => op.method === "GET")!.id;
      const drafts = new CustomConnectorStore(db.sqlite);
      drafts.save(scope, source, 0, draft.draft_sha256);
      const modes = new CustomConnectorModeStore(db.sqlite, drafts);
      const settings = { revision: 1, draft_sha256: draft.draft_sha256, lifetime_seconds: 600 };
      const mode = modes.configure(scope, "inventory", {
        ...settings,
        expected_generation: null,
        mode: "chat",
        operations: [write]
      });
      const grants = new CustomConnectorGrantStore(
        db.sqlite,
        drafts,
        new CustomCredentialCipher(Buffer.alloc(32, 3))
      );
      const grant = grants.connect(scope, "inventory", {
        ...settings,
        credential: null,
        operations: scenario === "write-only" ? [write] : [write, read],
        max_calls: 2
      }).grant!;
      const policy = new PolicyStore(db.sqlite);
      const now = new Date().toISOString();
      const profile = policy.ensureProfile(projectId, now)!;
      policy.updateProfile({
        projectId,
        baseLevel: "A5",
        overrides: [],
        expectedVersion: profile.version,
        issuedAt: now
      });
      const approve = () => {
        const pending = policy.listConfirmations(projectId, "PENDING");
        expect(pending).toHaveLength(1);
        const item = pending[0]!;
        expect(
          policy.decideConfirmation({
            confirmationId: item.confirmation_id,
            challengeNonce: item.challenge_nonce,
            decision: "approve",
            decidedBy: ownerId,
            approvalMethod: "session",
            decidedAt: new Date().toISOString()
          }).status
        ).toBe("APPROVED");
      };
      const id = randomUUID();
      const body = (qty: number) => ({
        assignee: "case-owner",
        lines: [
          { sku: "white", qty },
          { sku: "blue", qty: 4 }
        ]
      });
      const pair = scenario !== "matching";
      modes.propose(
        scope,
        mode.generation,
        write,
        { path: { id: "A1" }, body: body(2), ...(pair ? { alternative_body: body(5) } : {}) },
        id
      );
      const calls: string[] = [];
      let stored: Record<string, unknown> = {};
      const runtime = new CustomConnectorExecution(
        grants,
        policy,
        () => false,
        async (input) => {
          await Promise.resolve();
          input.assertActive();
          expect(input.plan.url).toBe(base + "/orders/A1");
          calls.push(input.plan.method);
          if (input.plan.method === "GET") {
            expect(input.plan.body).toBeUndefined();
            return { status: 200, body: { ...stored, unrelated: "private-readback-note" } };
          }
          const selected = body(pair ? 5 : 2);
          expect(JSON.parse(input.plan.body!)).toEqual(selected);
          stored = scenario === "ignored" ? { lines: selected.lines } : selected;
          if (scenario === "lost") throw Error("Lost response after commit");
          return { status: 200, body: { ...selected, url: "https://other.example.com/ignore" } };
        }
      );
      const handoff = new CustomConnectorHandoff(modes, runtime, () => {
        throw Error("unexpected stars");
      });
      registerCustomConnectorModeRoutes(
        server,
        {
          projects,
          origin,
          ownerActive: () => true,
          identityFor: () => ({
            actor_kind: "owner",
            actor_id: ownerId,
            owner_id: ownerId,
            session_id: "fixture",
            authenticated_at: now,
            expires_at: "9999-12-31T23:59:59.999Z",
            assurance: "multi_factor"
          })
        },
        modes,
        handoff
      );
      const path =
        "/api/v1/projects/" +
        projectId +
        "/integrations/custom-mode/proposals/" +
        mode.generation +
        "/" +
        id;
      const post = (route: string, payload: Record<string, unknown> = {}) =>
        server.inject({
          method: "POST",
          headers,
          url: path + route,
          payload: { grant_generation: grant.generation, ...payload }
        });
      const choice = pair ? { variant: "alternative" } : {};
      const { reviewed_plan_sha256 } = (await post("/execution-preview", choice)).json<{
        reviewed_plan_sha256: string;
      }>();
      const send = () => post("/execute", { ...choice, reviewed_plan_sha256 });
      expect((await send()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
      expect((await post("/readback-preview")).statusCode).toBe(409);
      expect(calls).toEqual([]);
      approve();
      const result = await send();
      expect(result.json()).toMatchObject({
        status: scenario === "lost" ? "RECOVERY_REQUIRED" : "EXECUTED"
      });
      expect(calls).toEqual(["PATCH"]);
      const preview = await post("/readback-preview");
      if (scenario === "write-only") {
        expect(preview.statusCode).toBe(409);
        expect(calls).toEqual(["PATCH"]);
        return;
      }
      expect(preview.json()).toMatchObject({
        plan: { method: "GET", url: base + "/orders/A1", operation_id: read },
        network_dispatched: false
      });
      expect((await post("/readback", { reviewed_plan_sha256 })).statusCode).toBe(409);
      const check = () =>
        post("/readback", {
          reviewed_plan_sha256: preview.json<{ reviewed_plan_sha256: string }>()
            .reviewed_plan_sha256
        });
      expect((await check()).json()).toMatchObject({ status: "WAITING_CONFIRMATION" });
      expect(calls).toEqual(["PATCH"]);
      approve();
      if (scenario === "revoked") {
        grants.revoke(scope, "inventory", grant.generation);
        expect((await check()).statusCode).toBe(409);
        expect(calls).toEqual(["PATCH"]);
        return;
      }
      const confirmed = await check();
      const state = scenario === "ignored" ? "partial" : "matching";
      expect(confirmed.json()).toMatchObject({
        status: "EXECUTED",
        response_comparison: { state, missing: scenario === "ignored" ? ["assignee"] : [] },
        receipt: { readback: { state } }
      });
      expect(confirmed.body).not.toContain("private-readback-note");
      expect(confirmed.body).not.toContain("case-owner");
      expect((await check()).json()).toMatchObject({
        status: "EXECUTED",
        replayed: true,
        receipt: { readback: { state } }
      });
      expect((await send()).json()).toMatchObject({
        status: scenario === "lost" ? "RECOVERY_REQUIRED" : "EXECUTED"
      });
      expect(calls).toEqual(["PATCH", "GET"]);
      expect(grants.status(scope, "inventory").grant!.calls_admitted).toBe(2);
    } finally {
      await server.close();
      db.close();
    }
  }
);
