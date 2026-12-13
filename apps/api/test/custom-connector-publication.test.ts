import { createHash } from "node:crypto";
import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { registerCustomConnectorLibraryRoutes } from "../src/integrations/custom-connector-library-routes.js";
import {
  assembleCatalogPublication,
  reviewCatalogSubmission
} from "../src/integrations/custom-connector-publication.js";
import { CustomConnectorCatalog } from "../src/integrations/custom-connector-catalog.js";

it("requires owner MFA and consent, then assembles an offline reviewed version without publishing", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    const project = projects.createEmptyProject(
      "private-project-identifier",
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
        info: { description: "fixture-private-source" },
        paths: { "/contacts": { get: {} } }
      })
    };
    const drafts = new CustomConnectorStore(db.sqlite);
    const draft = compileCustomConnectorDraft(source);
    drafts.save(scope, source, 0, draft.draft_sha256);
    let owner = "owner-a";
    let identity = { ...LOCAL_DEVELOPMENT_IDENTITY, assurance: "single_factor" as const } as typeof LOCAL_DEVELOPMENT_IDENTITY;
    const origin = "https://kosmora.example";
    registerCustomConnectorLibraryRoutes(
      app,
      {
        origin,
        projects,
        ownerActive: () => true,
        identityFor: () => ({ ...identity, owner_id: owner, actor_id: owner })
      },
      drafts
    );
    const base = "/api/v1/projects/" + project.id + "/integrations/custom/crm";
    const payload = {
      revision: 1,
      draft_sha256: draft.draft_sha256,
      id: "fixture-crm",
      version: 1,
      title: "CRM",
      summary: "Public fixture",
      public_description_confirmed: true
    };
    const call = (body: object = payload, from = origin, consent = "explicit") =>
      app.inject({
        method: "POST",
        url: base + "/publication-preview",
        headers: {
          origin: from,
          "x-kosmora-integration-consent": consent
        },
        payload: body
      });
    expect((await call(payload, "https://other.example")).statusCode).toBe(403);
    owner = "owner-b";
    expect((await call()).statusCode).toBe(404);
    owner = "owner-a";
    expect((await call()).statusCode).toBe(403);
    identity = { ...LOCAL_DEVELOPMENT_IDENTITY, assurance: "multi_factor" };
    expect((await call(payload, origin, "no")).statusCode).toBe(403);
    expect((await call({ ...payload, draft_sha256: "0".repeat(64) })).statusCode).toBe(409);
    const response = await call();
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain("fixture-private-source");
    expect(response.body).not.toContain(project.id);
    expect(response.body).not.toContain("owner-a");
    const reviewed = reviewCatalogSubmission(response.body);
    expect(reviewed.published).toBe(false);
    expect(() =>
      reviewCatalogSubmission(
        JSON.stringify({ ...reviewed, entry: { ...reviewed.entry, title: "changed" } })
      )
    ).toThrow("CUSTOM_PUBLICATION_DIGEST_MISMATCH");
    const current = JSON.stringify({ format: "kosmora.custom-catalog.v1", entries: [] });
    const input = {
      current,
      current_sha256: createHash("sha256").update(current).digest("hex"),
      submission: response.body,
      reviewed_submission_sha256: reviewed.submission_sha256,
      expected_entry_version: 0
    };
    expect(() =>
      assembleCatalogPublication({ ...input, reviewed_submission_sha256: "0".repeat(64) })
    ).toThrow("CUSTOM_PUBLICATION_DIGEST_MISMATCH");
    const candidate = assembleCatalogPublication(input);
    expect(candidate).toMatchObject({ publication_authorized: false, deployed: false });
    expect(
      new CustomConnectorCatalog(candidate.manifest, candidate.catalog_sha256).list().items
    ).toHaveLength(1);
    expect(() =>
      assembleCatalogPublication({
        ...input,
        current: candidate.manifest,
        current_sha256: candidate.catalog_sha256
      })
    ).toThrow("CUSTOM_PUBLICATION_VERSION_CONFLICT");
    expect(
      (await app.inject("/api/v1/projects/" + project.id + "/integrations/custom-catalog")).json()
    ).toMatchObject({ available: false, items: [] });
    expect(drafts.list(scope)).toHaveLength(1);
    drafts.revoke(scope, "crm", 1);
    expect((await call()).statusCode).toBe(409);
  } finally {
    await app.close();
    db.close();
  }
});
