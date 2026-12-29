import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { registerCustomConnectorModeRoutes } from "../src/integrations/custom-connector-mode-routes.js";
import { PolicyStore, ProjectStore } from "@cosmora/db";
import { connectorDatabase } from "./fixtures/isolated-connector-database.js";
import { expect, it, vi } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import {
  compareReturnedFields,
  CustomConnectorExecution
} from "../src/integrations/custom-connector-execution.js";
import { CustomConnectorHandoff } from "../src/integrations/custom-connector-handoff.js";
import type { executeCustomHttpsRequest } from "../src/integrations/custom-connector-https.js";

it("compares response fields without assuming success or exposing field values", () => {
  const values = {
    quantity: 2,
    config: { title: "fixture-private", enabled: true },
    items: [1, 2]
  };
  const body = JSON.stringify(values);
  expect(
    compareReturnedFields(body, 200, {
      ...values,
      config: { enabled: true, title: "fixture-private" },
      extra: 1
    }).state
  ).toBe("matching");
  expect(compareReturnedFields(body, 200, { quantity: 2 })).toMatchObject({
    state: "partial",
    missing: ["config", "items"]
  });
  const mismatch = compareReturnedFields(body, 200, { ...values, items: [2, 1], quantity: "2" });
  expect(mismatch).toMatchObject({ state: "different", different: ["quantity", "items"] });
  expect(JSON.stringify(mismatch)).not.toContain("fixture-private");
  for (const code of [202, 204, 400])
    expect(compareReturnedFields(body, code, values).state).toBe("unavailable");
  expect(compareReturnedFields(body, 200, { ok: true }).state).toBe("unavailable");
});

it.each([undefined, "primary", "alternative"] as const)(
  "agent proposal %s requires a separate owner grant and exact confirmation, and replay cannot dispatch twice",
  async (variant) => {
    const db = await connectorDatabase();
    try {
      const project = new ProjectStore(db.sqlite).createEmptyProject(
        "fixture",
        "Fixture",
        "owner-a",
        "ACTIVE"
      );
      const scope = { ownerId: "owner-a", projectId: project.id };
      const source = {
        connectorId: "crm",
        baseUrl: "https://api.example.com",
        document: JSON.stringify({
          openapi: "3.0.3",
          paths: variant
            ? {
                "/orders/{id}": {
                  parameters: [
                    { name: "id", in: "path", required: true, schema: { type: "string" } }
                  ],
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
                                  required: ["sku", "quantity"],
                                  properties: {
                                    sku: { type: "string" },
                                    quantity: { type: "integer" }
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
              }
            : { "/contacts": { post: {} } }
        })
      };
      const draft = compileCustomConnectorDraft(source);
      const operation = draft.operations[0]!.id;
      const drafts = new CustomConnectorStore(db.sqlite);
      drafts.save(scope, source, 0, draft.draft_sha256);
      const proposals = new CustomConnectorModeStore(db.sqlite, drafts);
      const mode = proposals.configure(scope, "crm", {
        mode: variant ? "stars" : "chat",
        subject_id: variant ? "work-123" : "",
        revision: 1,
        draft_sha256: draft.draft_sha256,
        operations: [operation],
        expected_generation: null,
        lifetime_seconds: 600
      });
      const proposal = randomUUID();
      const order = (quantity: number) => ({
        assignee: "case-owner",
        lines: [
          { sku: "red", quantity },
          { sku: "blue", quantity: 4 }
        ]
      });
      if (variant) {
        expect(proposals.tools(scope, "stars", () => true, "work-123")).toEqual([]);
        proposals.setStarsAuthority(
          (_, subject, action) => subject === "work-123" && action.method === "PATCH"
        );
        const tool = proposals.tools(scope, "stars", () => true, "work-123")[0]!;
        expect(proposals.tools(scope, "stars", () => true, "other")).toEqual([]);
        expect(tool.definition.function.parameters).toHaveProperty("properties.alternative_body");
        const args = {
          path: { id: "A1" },
          body: order(1),
          alternative_body: order(2)
        };
        for (const invalid of [
          { ...args, alternative_body: args.body },
          { ...args, alternative_body: { ...order(2), lines: [{ sku: "red", quantity: "two" }] } },
          { ...args, alternative_body: { ...order(2), path: "other" } },
          { ...args, body: null }
        ])
          expect(() =>
            proposals.propose(scope, mode.generation, operation, invalid, proposal)
          ).toThrow();
        expect(proposals.proposals(scope)).toEqual([]);
        expect(await tool.invoke(args, proposal)).toMatchObject({
          variant_count: 2,
          external_dispatched: false
        });
        expect(proposals.proposals(scope)[0]).toMatchObject({
          variant_count: 2,
          subject_id: "work-123"
        });
        expect(JSON.stringify(proposals.proposals(scope))).not.toContain("quantity");
        expect(() =>
          proposals.propose(
            scope,
            mode.generation,
            operation,
            { ...args, alternative_body: order(3) },
            proposal
          )
        ).toThrow("CUSTOM_MODE_PROPOSAL_CONFLICT");
        expect(() =>
          proposals.review({ ...scope, ownerId: "other" }, mode.generation, proposal)
        ).toThrow();
      } else proposals.propose(scope, mode.generation, operation, {}, proposal);
      const grants = new CustomConnectorGrantStore(
        db.sqlite,
        drafts,
        new CustomCredentialCipher(Buffer.alloc(32, 1))
      );
      const policy = new PolicyStore(db.sqlite);
      const now = new Date().toISOString();
      const profile = policy.ensureProfile(project.id, now)!;
      policy.updateProfile({
        projectId: project.id,
        baseLevel: "A5",
        overrides: [],
        expectedVersion: profile.version,
        issuedAt: now
      });
      const effect = vi.fn<typeof executeCustomHttpsRequest>((input) => {
        input.assertActive();
        expect(input.plan.method).toBe(variant ? "PATCH" : "POST");
        if (variant) {
          expect(input.plan.url).toBe("https://api.example.com/orders/A1");
          const chosen = order(variant === "primary" ? 1 : 2);
          expect(JSON.parse(input.plan.body!)).toEqual(chosen);
          return Promise.resolve({ status: 200, body: { lines: chosen.lines } });
        }
        return Promise.resolve({ status: 200, body: { fixture: true } });
      });
      const execution = new CustomConnectorExecution(grants, policy, () => false, effect);
      let eligible = true;
      const checkStars = (owner: typeof scope, work: string) => {
        expect(owner).toEqual(scope);
        expect(work).toBe("work-123");
        if (!eligible) throw Error("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
      };
      const handoff = new CustomConnectorHandoff(proposals, execution, checkStars);
      expect(() =>
        handoff.preview(scope, mode.generation, proposal, randomUUID(), variant)
      ).toThrow("CUSTOM_GRANT_CHANGED");
      const grant = grants.connect(scope, "crm", {
        revision: 1,
        draft_sha256: draft.draft_sha256,
        operations: [operation],
        credential: null,
        lifetime_seconds: 600,
        max_calls: 2
      }).grant!;
      const key = [scope, mode.generation, proposal, grant.generation] as const;
      expect(() => handoff.preview(...key, variant ? undefined : "primary")).toThrow(
        "CUSTOM_VARIANT_REQUIRED"
      );
      const preview = handoff.preview(...key, variant);
      if (variant) {
        const server = Fastify();
        const origin = "https://app.example.com";
        const headers = { origin, "x-kosmora-integration-consent": "explicit" };
        let mfa = false;
        registerCustomConnectorModeRoutes(
          server,
          {
            projects: new ProjectStore(db.sqlite),
            origin,
            ownerActive: () => true,
            identityFor: () => ({
              actor_id: scope.ownerId,
              owner_id: scope.ownerId,
              actor_kind: "owner",
              session_id: "fixture",
              authenticated_at: now,
              expires_at: "9999-12-31T23:59:59.999Z",
              assurance: mfa ? "multi_factor" : "local"
            })
          },
          proposals,
          handoff
        );
        try {
          const path =
            "/api/v1/projects/" +
            scope.projectId +
            "/integrations/custom-mode/proposals/" +
            mode.generation +
            "/" +
            proposal;
          const url = path + "/execution-preview";
          const detail = await server.inject({ method: "GET", url: path });
          expect(detail.headers["cache-control"]).toContain("no-store");
          expect(detail.json()).toMatchObject({
            project_id: scope.projectId,
            project_title: "Fixture",
            generation: mode.generation,
            mode: "stars",
            subject_id: "work-123",
            execution_authorized: false
          });
          expect(
            (await server.inject({ method: "GET", url: path.replace("/fixture/", "/other/") }))
              .statusCode
          ).toBe(404);
          const payload = { grant_generation: grant.generation, variant };
          const post = { method: "POST" as const, headers, url, payload };
          expect((await server.inject(post)).statusCode).toBe(403);
          mfa = true;
          expect((await server.inject({ ...post, headers: { origin } })).statusCode).toBe(403);
          expect(
            (await server.inject({ ...post, payload: { grant_generation: grant.generation } }))
              .statusCode
          ).toBe(409);
          expect(
            (await server.inject({ ...post, payload: { ...payload, variant: "both" } })).statusCode
          ).toBe(400);
          expect((await server.inject(post)).json()).toEqual(preview);
          const swapped = await server.inject({
            ...post,
            url: path + "/execute",
            payload: {
              ...payload,
              variant: variant === "primary" ? "alternative" : "primary",
              reviewed_plan_sha256: preview.reviewed_plan_sha256
            }
          });
          expect(swapped.statusCode).toBe(409);
          expect(swapped.json()).toMatchObject({ error: { code: "CUSTOM_PLAN_CHANGED" } });
          expect(effect).not.toHaveBeenCalled();
        } finally {
          await server.close();
        }
      }
      expect(preview.request_id).toBe(proposal);
      expect(preview.network_dispatched).toBe(false);
      expect(() => handoff.invoke(...key, "0".repeat(64), undefined, variant)).toThrow(
        "CUSTOM_PLAN_CHANGED"
      );
      const invoke = () =>
        handoff.invoke(
          scope,
          mode.generation,
          proposal,
          grant.generation,
          preview.reviewed_plan_sha256,
          undefined,
          variant
        );
      expect(await invoke()).toMatchObject({ status: "WAITING_CONFIRMATION" });
      const reopen = () =>
        new CustomConnectorHandoff(
          proposals,
          new CustomConnectorExecution(grants, policy, () => false, effect),
          checkStars
        ).review(scope, mode.generation, proposal);
      const choice = variant ?? "single";
      expect(reopen()).toMatchObject({
        decision: { variant: choice, status: "WAITING_CONFIRMATION" }
      });
      expect(JSON.stringify(reopen())).not.toContain("challenge_nonce");
      if (variant) {
        eligible = false;
        expect(() => reopen()).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
        expect(() => invoke()).toThrow("CUSTOM_STARS_PROPOSAL_UNAVAILABLE");
        eligible = true;
      }
      const other = variant === "primary" ? "alternative" : "primary";
      const competing = () => {
        const restored = new CustomConnectorHandoff(proposals, execution, checkStars);
        return restored.invoke(
          ...key,
          restored.preview(...key, other).reviewed_plan_sha256,
          undefined,
          other
        );
      };
      if (variant) {
        expect(() =>
          handoff.invoke(...key, preview.reviewed_plan_sha256, undefined, other)
        ).toThrow("CUSTOM_PLAN_CHANGED");
        expect(await competing()).toMatchObject({ status: "PAUSED" });
        expect(policy.listConfirmations(project.id, "PENDING")).toHaveLength(1);
      }
      expect(effect).not.toHaveBeenCalled();
      const confirmation = policy.listConfirmations(project.id, "PENDING")[0]!;
      expect(
        policy.decideConfirmation({
          confirmationId: confirmation.confirmation_id,
          challengeNonce: confirmation.challenge_nonce,
          decision: "approve",
          decidedBy: scope.ownerId,
          approvalMethod: "session",
          decidedAt: new Date().toISOString()
        }).status
      ).toBe("APPROVED");
      expect(reopen()).toMatchObject({ decision: { variant: choice, status: "READY" } });
      const sent = await invoke();
      expect(reopen()).toMatchObject({ decision: { variant: choice, status: "SUCCEEDED" } });
      expect(effect).toHaveBeenCalledTimes(1);
      expect(sent).toMatchObject({
        status: "EXECUTED",
        response_available: true,
        receipt: { external_effect_verified: false }
      });
      if (variant)
        expect(sent).toMatchObject({
          response_comparison: { state: "partial", missing: ["assignee"], different: [] }
        });
      if (variant) expect(await competing()).toMatchObject({ status: "PAUSED" });
      const replay = await invoke();
      expect(replay).not.toHaveProperty("response_comparison");
      expect(replay).toMatchObject({
        status: "EXECUTED",
        replayed: true,
        response_available: false
      });
      expect(effect).toHaveBeenCalledTimes(1);
      proposals.revoke(scope, mode.generation);
      expect(() => invoke()).toThrow("CUSTOM_MODE_PROPOSAL_NOT_FOUND");
      expect(effect).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  }
);
