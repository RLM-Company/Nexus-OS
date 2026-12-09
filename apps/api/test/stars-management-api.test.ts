import type {
  IdentityContext,
  ManagementProposal,
  ManagementProposalInput,
  StarsOrganization
} from "@cosmora/contracts";
import { openDatabase, runMigrations, StarsOrgStore } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerStarsMissionRoutes } from "../src/stars-mission-routes.js";

it("previews without a write, checks exact confirmation, and audits the committed version", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const store = new StarsOrgStore(db.sqlite);
    let identity: IdentityContext = {
      owner_id: "alice",
      actor_id: "alice",
      actor_kind: "owner",
      assurance: "local",
      session_id: "test",
      authenticated_at: "2026-12-09T00:00:00.000Z",
      expires_at: "2099-12-09T00:00:00.000Z"
    };
    registerStarsMissionRoutes({
      app,
      store: { get: () => null, list: () => [], save: (value: unknown) => value } as never,
      orgStore: store,
      identityFor: () => identity
    });
    const org = store.createOrganization("alice", "alice", "management", {
      name: "Holding",
      autonomy: "A5",
      departments: [],
      participants: [],
      assignments: []
    });
    const base = "/api/v1/stars/organizations/" + encodeURIComponent(org.team_scope);
    const input: ManagementProposalInput = {
      source: "template",
      brief: "Разработать сайт",
      department_name: "IT",
      parent_id: null,
      template: "auto"
    };
    const body = { expected_version: org.version, input };
    const preview = await app.inject({
      method: "POST",
      url: base + "/management/preview",
      payload: body
    });
    expect(preview.statusCode).toBe(200);
    const proposal = preview.json<ManagementProposal>();
    expect(store.organization(org.team_scope, "alice")).toEqual(org);
    const approved = { ...body, proposal_id: proposal.proposal_id, confirm: true };
    expect(
      (
        await app.inject({
          method: "POST",
          url: base + "/management/apply",
          payload: { ...approved, confirm: false }
        })
      ).statusCode
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: base + "/management/apply",
          payload: { ...approved, input: { ...input, department_name: "Changed" } }
        })
      ).statusCode
    ).toBe(409);
    identity = { ...identity, owner_id: "bob", actor_id: "bob" };
    expect(
      (await app.inject({ method: "POST", url: base + "/management/preview", payload: body }))
        .statusCode
    ).toBe(404);
    identity = { ...identity, owner_id: "alice", actor_id: "worker" };
    expect(
      (await app.inject({ method: "POST", url: base + "/management/apply", payload: approved }))
        .statusCode
    ).toBe(403);
    identity = { ...identity, actor_id: "alice" };
    const applied = await app.inject({
      method: "POST",
      url: base + "/management/apply",
      payload: approved
    });
    expect(applied.statusCode).toBe(200);
    const saved = applied.json<StarsOrganization & { execution_enabled: boolean }>();
    expect(saved.configuration).toEqual(proposal.configuration);
    expect(saved.version).toBe(2);
    expect(saved.execution_enabled).toBe(false);
    expect(saved.management_receipt).toEqual({
      proposal_id: proposal.proposal_id,
      base_version: 1,
      source: "template"
    });
    expect(store.organization(org.team_scope, "alice", 1)).toEqual(org);
    expect(
      (await app.inject({ method: "POST", url: base + "/management/apply", payload: approved }))
        .statusCode
    ).toBe(409);
    expect(store.organization(org.team_scope, "alice")?.version).toBe(2);
  } finally {
    await app.close();
    db.close();
  }
});
