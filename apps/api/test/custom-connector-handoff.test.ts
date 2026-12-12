import { randomUUID } from "node:crypto";
import { openDatabase, PolicyStore, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it, vi } from "vitest";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomConnectorModeStore } from "../src/integrations/custom-connector-mode-store.js";
import { CustomConnectorGrantStore } from "../src/integrations/custom-connector-grant-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import { CustomConnectorExecution } from "../src/integrations/custom-connector-execution.js";
import { CustomConnectorHandoff } from "../src/integrations/custom-connector-handoff.js";
import type { executeCustomHttpsRequest } from "../src/integrations/custom-connector-https.js";

it("agent proposals require a separate owner grant and exact confirmation, and replay cannot dispatch twice", async () => {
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
    const source = {
      connectorId: "crm",
      baseUrl: "https://api.example.com",
      document: JSON.stringify({ openapi: "3.0.3", paths: { "/contacts": { post: {} } } })
    };
    const draft = compileCustomConnectorDraft(source);
    const operation = draft.operations[0]!.id;
    const drafts = new CustomConnectorStore(db.sqlite);
    drafts.save(scope, source, 0, draft.draft_sha256);
    const proposals = new CustomConnectorModeStore(db.sqlite, drafts);
    const mode = proposals.configure(scope, "crm", {
      mode: "chat",
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: [operation],
      expected_generation: null,
      lifetime_seconds: 600
    });
    const proposal = randomUUID();
    proposals.propose(scope, mode.generation, operation, {}, proposal);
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
      expect(input.plan.method).toBe("POST");
      return Promise.resolve({ status: 200, body: { fixture: true } });
    });
    const execution = new CustomConnectorExecution(grants, policy, () => false, effect);
    const handoff = new CustomConnectorHandoff(proposals, execution);
    expect(() => handoff.preview(scope, mode.generation, proposal, randomUUID())).toThrow(
      "CUSTOM_GRANT_CHANGED"
    );
    const grant = grants.connect(scope, "crm", {
      revision: 1,
      draft_sha256: draft.draft_sha256,
      operations: [operation],
      credential: null,
      lifetime_seconds: 600,
      max_calls: 2
    }).grant!;
    const preview = handoff.preview(scope, mode.generation, proposal, grant.generation);
    expect(preview.request_id).toBe(proposal);
    expect(preview.network_dispatched).toBe(false);
    expect(() =>
      handoff.invoke(scope, mode.generation, proposal, grant.generation, "0".repeat(64))
    ).toThrow("CUSTOM_PLAN_CHANGED");
    const invoke = () =>
      handoff.invoke(
        scope,
        mode.generation,
        proposal,
        grant.generation,
        preview.reviewed_plan_sha256
      );
    expect(await invoke()).toMatchObject({ status: "WAITING_CONFIRMATION" });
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
    expect(await invoke()).toMatchObject({ status: "EXECUTED", response_available: true });
    expect(await invoke()).toMatchObject({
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
});
