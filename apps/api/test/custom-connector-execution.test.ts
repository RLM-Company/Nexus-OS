import { randomUUID } from "node:crypto";
import { openDatabase, PolicyStore, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it, vi } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import { customConnectorGrantPrivacy } from "../src/integrations/custom-connector-grant-privacy.js";
import type { executeCustomHttpsRequest } from "../src/integrations/custom-connector-https.js";

const source = {
  connectorId: "crm",
  baseUrl: "https://api.example.com",
  document: JSON.stringify({
    openapi: "3.0.3",
    components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-API-Key" } } },
    security: [{ key: [] }],
    paths: {
      "/contacts": {
        get: {
          parameters: [{ name: "query", in: "query", schema: { type: "string" } }]
        }
      }
    }
  })
};

const structuredSource = {
  ...source,
  document: JSON.stringify({
    openapi: "3.1.0",
    components: { securitySchemes: { key: { type: "apiKey", in: "header", name: "X-API-Key" } } },
    security: [{ key: [] }],
    paths: {
      "/orders": {
        post: {
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["items"],
                  properties: {
                    items: {
                      type: "array",
                      minItems: 1,
                      items: {
                        type: "object",
                        additionalProperties: false,
                        required: ["sku"],
                        properties: { sku: { type: "string" } }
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
  })
};

it.each([
  {
    method: "GET",
    source,
    original: { query: { query: "first" } },
    changed: { query: { query: "different" } }
  },
  {
    method: "POST",
    source: structuredSource,
    original: { body: { items: [{ sku: "one" }, { sku: "two" }] } },
    changed: { body: { items: [{ sku: "two" }, { sku: "one" }] } }
  }
])(
  "manual custom $method calls require exact approval, consume one bounded admission and never replay external effects",
  async ({ source, method, original, changed }) => {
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
      const op = draft.operations[0]!.id;
      const grants = new CustomConnectorGrantStore(
        db.sqlite,
        drafts,
        new CustomCredentialCipher(Buffer.alloc(32, 1))
      );
      const settings = {
        revision: 1,
        draft_sha256: draft.draft_sha256,
        operations: [op],
        credential: { kind: "api_key", name: "X-API-Key", value: "private-fixture-key" },
        lifetime_seconds: 600,
        max_calls: 1
      };
      expect(() =>
        grants.connect(scope, "crm", {
          ...settings,
          credential: { kind: "bearer", value: "fixture" }
        })
      ).toThrow("CUSTOM_AUTH_REQUIREMENT_MISMATCH");
      const grant = grants.connect(scope, "crm", settings).grant!;
      expect(JSON.stringify(grant)).not.toContain("private-fixture-key");
      expect(
        JSON.stringify(db.sqlite.prepare("SELECT * FROM kosmora_custom_connector_grants").all())
      ).not.toContain("private-fixture-key");
      const policy = new PolicyStore(db.sqlite);
      const now = new Date().toISOString();
      const profile = policy.ensureProfile(project.id, now);
      policy.updateProfile({
        projectId: project.id,
        baseLevel: "A5",
        overrides: [],
        expectedVersion: profile!.version,
        issuedAt: now
      });
      const effect = vi.fn<typeof executeCustomHttpsRequest>((input) => {
        input.assertActive();
        expect(input.plan.method).toBe(method);
        if ("body" in original) expect(input.plan.body).toBe(JSON.stringify(original.body));
        expect(input.credential).toMatchObject({ kind: "api_key", value: "private-fixture-key" });
        return Promise.resolve({ status: 200, body: { contact: "private-fixture-response" } });
      });
      let stopped = false;
      const execution = new CustomConnectorExecution(grants, policy, () => stopped, effect);
      const planInput = {
        revision: 1,
        generation: grant.generation,
        operation_id: op,
        arguments: original
      };
      const plan = execution.plan(scope, "crm", planInput);
      const call = {
        ...planInput,
        request_id: randomUUID(),
        reviewed_plan_sha256: plan.reviewed_plan_sha256
      };
      const pending = await execution.invoke(scope, "crm", call);
      expect(pending.status).toBe("WAITING_CONFIRMATION");
      expect(effect).not.toHaveBeenCalled();
      const confirmation = policy.listConfirmations(project.id, "PENDING")[0]!;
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
      await expect(execution.invoke(scope, "crm", { ...call, arguments: changed })).rejects.toThrow(
        "CUSTOM_PLAN_CHANGED"
      );
      await expect(
        execution.invoke(scope, "crm", call, () => {
          throw Error("CUSTOM_SESSION_CHANGED");
        })
      ).rejects.toThrow("CUSTOM_SESSION_CHANGED");
      expect(effect).not.toHaveBeenCalled();
      expect(grants.status(scope, "crm").grant?.calls_admitted).toBe(0);
      const executed = await execution.invoke(scope, "crm", call);
      expect(executed).toMatchObject({
        status: "EXECUTED",
        response_available: true,
        response: { contact: "private-fixture-response" }
      });
      expect(await execution.invoke(scope, "crm", call)).toMatchObject({
        status: "EXECUTED",
        replayed: true,
        response_available: false
      });
      expect(effect).toHaveBeenCalledTimes(1);
      expect(grants.status(scope, "crm").grant?.calls_admitted).toBe(1);
      expect(
        JSON.stringify(db.sqlite.prepare("SELECT * FROM policy_operations").all())
      ).not.toContain("private-fixture-response");
      stopped = true;
      await expect(execution.invoke(scope, "crm", call)).rejects.toThrow(
        "CUSTOM_EXECUTION_STOPPED"
      );
      stopped = false;
      grants.revoke(scope, "crm", grant.generation);
      await expect(execution.invoke(scope, "crm", call)).rejects.toThrow("CUSTOM_GRANT_CHANGED");
      expect(effect).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  }
);

it("ambiguous authentication cannot become a grant and privacy erases sealed grants", async () => {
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
    const grants = new CustomConnectorGrantStore(
      db.sqlite,
      drafts,
      new CustomCredentialCipher(Buffer.alloc(32, 1))
    );
    const parsed = JSON.parse(source.document) as { security: unknown[] };
    parsed.security.push({});
    const ambiguous = { ...source, document: JSON.stringify(parsed) };
    const draft = compileCustomConnectorDraft(ambiguous);
    drafts.save(scope, ambiguous, 0, draft.draft_sha256);
    expect(() =>
      grants.connect(scope, "crm", {
        revision: 1,
        draft_sha256: draft.draft_sha256,
        operations: [draft.operations[0]!.id],
        credential: null,
        lifetime_seconds: 60,
        max_calls: 1
      })
    ).toThrow("CUSTOM_AUTH_REQUIREMENT_UNSUPPORTED");
    const exact = compileCustomConnectorDraft(source);
    drafts.save(scope, source, 1, exact.draft_sha256);
    grants.connect(scope, "crm", {
      revision: 2,
      draft_sha256: exact.draft_sha256,
      operations: [exact.operations[0]!.id],
      credential: { kind: "api_key", name: "X-API-Key", value: "private-fixture-key" },
      lifetime_seconds: 60,
      max_calls: 1
    });
    const privacy = customConnectorGrantPrivacy(db.sqlite);
    const exported = await privacy.export("owner-a");
    expect(exported.records.grants).toHaveLength(1);
    expect(JSON.stringify(exported)).not.toMatch(/credential_ciphertext|private-fixture-key/);
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES (?,1,'deleting','fixture',datetime('now'),datetime('now'))"
      )
      .run("owner-a");
    expect(await privacy.quiesce("owner-a", 1)).toEqual({ drained: true, fence_epoch: 1 });
    expect(await privacy.delete("owner-a", 1)).toEqual({ deleted_records: 1 });
    expect(
      db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_custom_connector_grants").get()?.n
    ).toBe(0);
  } finally {
    db.close();
  }
});
