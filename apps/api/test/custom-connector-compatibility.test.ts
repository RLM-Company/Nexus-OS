import { openDatabase, ProjectStore, runMigrations } from "@cosmora/db";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import { compileConnectorBuilderProposal } from "../src/integrations/custom-connector-builder.js";
import {
  compileCustomConnectorDraft,
  previewCustomConnectorDraft
} from "../src/integrations/custom-connector-draft.js";
import { registerCustomConnectorDraftRoutes } from "../src/integrations/custom-connector-draft-routes.js";
import { registerCustomConnectorLibraryRoutes } from "../src/integrations/custom-connector-library-routes.js";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";

const source = (paths: object, extra: object = {}) => ({
  connectorId: "crm",
  baseUrl: "https://api.example.com",
  document: JSON.stringify({ openapi: "3.1.0", paths, ...extra })
});

it("reports the offending field for each excluded operation and never echoes rejected values", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: { rows: { type: "array", items: { type: "string", enum: ["private-fixture"] } } }
  };
  const input = source({
    "/valid": { get: {}, "x-description": "private-fixture" },
    "/unsafe?api_key=private-fixture": { post: {} },
    "/orders": {
      get: { parameters: [{ name: "private-fixture", in: "header", example: "private-fixture" }] },
      post: { requestBody: { content: { "application/json": { schema } } } },
      patch: { servers: [{ url: "https://private-fixture.example" }] },
      put: { requestBody: { content: { "multipart/form-data": {} } } },
      delete: { security: [{ "private-fixture": [] }] },
      head: {},
      "private-fixture": {}
    },
    "/items": { parameters: [{ $ref: "#/components/parameters/private-fixture" }], get: {} }
  });
  const { compatibility, ...draft } = previewCustomConnectorDraft(input);
  expect(draft).toEqual(compileCustomConnectorDraft(input));
  expect(draft.operations.map((op) => op.path)).toEqual(["/valid"]);
  expect(compatibility.can_save).toBe(false);
  expect(
    compatibility.issues.map(({ operation_index, reason }) => ({ operation_index, reason }))
  ).toEqual(draft.skipped);
  expect(compatibility.issues.map(({ field_path }) => field_path)).toEqual([
    'paths["/items"].parameters[0].$ref',
    'paths["/orders"].get.parameters[0].in',
    'paths["/orders"].post.requestBody.content["application/json"].schema.properties["rows"].items.enum',
    'paths["/orders"].put.requestBody.content',
    'paths["/orders"].patch.servers',
    'paths["/orders"].delete.security[0]',
    'paths["/orders"].head',
    'paths["/orders"]',
    "paths[*]"
  ]);
  expect(compatibility.issues.at(-1)).toMatchObject({ path: null, method: "POST" });
  for (const issue of compatibility.issues) {
    expect(issue.review_only).toBe(false);
    expect(issue.message).toMatch(/[а-я]/iu);
    expect(issue.remediation).toMatch(/[а-я]/iu);
  }
  expect(JSON.stringify({ compatibility, draft })).not.toContain("private-fixture");
});

it("retains inherited and operation auth, warns on review-only schemes and rejects malformed security", () => {
  const extra = {
    components: {
      securitySchemes: {
        client: { type: "http", scheme: "bearer" },
        old: { type: "http", scheme: "basic" }
      }
    },
    security: [{ client: [] }]
  };
  const draft = previewCustomConnectorDraft(
    source(
      {
        "/orders": {
          get: {},
          post: { security: [{ old: [] }] },
          put: { security: [{ client: [] }, {}] }
        }
      },
      extra
    )
  );
  expect(draft.operations.map((op) => op.exact_auth)).toEqual([{ kind: "bearer" }, null, null]);
  expect(draft.operations.map((op) => op.auth_kinds)).toEqual([["bearer"], ["basic"], ["bearer"]]);
  expect(draft.compatibility).toMatchObject({
    can_save: true,
    issues: [
      {
        operation_index: 2,
        review_only: true,
        field_path: 'paths["/orders"].post.security',
        reason: "CUSTOM_AUTH_REQUIREMENT_UNSUPPORTED"
      },
      { operation_index: 3, review_only: true, field_path: 'paths["/orders"].put.security' }
    ]
  });
  const invalid = previewCustomConnectorDraft(
    source({ "/orders": { get: { security: null } } }, extra)
  );
  expect(invalid.operations).toEqual([]);
  expect(invalid.compatibility).toMatchObject({
    can_save: false,
    issues: [{ reason: "CUSTOM_UNSUPPORTED_SECURITY", review_only: false }]
  });
  const generated = compileConnectorBuilderProposal(
    {
      connector_id: "crm",
      base_url: "https://api.example.com",
      documentation: "GET /orders",
      auth: { kind: "unknown" }
    },
    {
      operations: [
        { method: "GET", path: "/orders", parameters: [], evidence: "GET /orders", body: null }
      ]
    }
  );
  const preview = previewCustomConnectorDraft({
    connectorId: "crm",
    baseUrl: "https://api.example.com",
    document: generated.document
  });
  expect(preview.draft_sha256).toBe(generated.draft.draft_sha256);
  expect(preview.compatibility.issues).toMatchObject([
    { field_path: "security", review_only: true }
  ]);
});

it("locates inherited Swagger body fields and keeps unsafe references a hard document error", () => {
  const swagger = {
    swagger: "2.0",
    consumes: ["application/json"],
    paths: {
      "/items": {
        parameters: [{ in: "body", schema: { type: "object", properties: {} } }],
        post: {}
      }
    }
  };
  const draft = previewCustomConnectorDraft({ ...source({}), document: JSON.stringify(swagger) });
  expect(draft.compatibility).toMatchObject({
    can_save: false,
    issues: [
      {
        method: "POST",
        field_path: 'paths["/items"].parameters[0].schema.additionalProperties'
      }
    ]
  });
  expect(() =>
    previewCustomConnectorDraft(
      source({ "/items": { post: { requestBody: { $ref: "https://private-fixture.example" } } } })
    )
  ).toThrow("CUSTOM_SPEC_EXTERNAL_REFERENCE");
  expect(previewCustomConnectorDraft(source({})).compatibility).toEqual({
    can_save: false,
    issues: []
  });
});

it("previews mixed and rejected operations, blocks direct saves and accepts a corrected revision", async () => {
  const db = openDatabase(":memory:");
  const app = Fastify();
  try {
    await runMigrations(db);
    const projects = new ProjectStore(db.sqlite);
    const owner = "owner-a";
    const project = projects.createEmptyProject("fixture", "Fixture", owner, "ACTIVE");
    const scope = { ownerId: owner, projectId: project.id };
    const origin = "https://kosmora.example";
    const deps = {
      origin,
      projects,
      ownerActive: () => true,
      identityFor: () => ({ ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: owner, actor_id: owner })
    };
    const store = new CustomConnectorStore(db.sqlite);
    registerCustomConnectorDraftRoutes(app, deps);
    registerCustomConnectorLibraryRoutes(app, deps, store);
    const path = "/api/v1/projects/" + project.id + "/integrations/custom";
    const check = async (paths: object, code: string | null) => {
      const input = source(paths);
      const payload = { base_url: input.baseUrl, document: input.document };
      const response = await app.inject({
        method: "POST",
        url: path + "/preview",
        headers: { origin },
        payload: { ...payload, connector_id: "crm" }
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toContain("no-store");
      const draft = response.json<ReturnType<typeof previewCustomConnectorDraft>>();
      expect(draft.compatibility.can_save).toBe(!code);
      expect(draft.compatibility.issues.length).toBe(code ? 1 : 0);
      const result = await app.inject({
        method: "PUT",
        url: path + "/crm",
        headers: { origin },
        payload: {
          ...payload,
          expected_revision: 0,
          reviewed_draft_sha256: draft.draft_sha256
        }
      });
      if (code) {
        expect(result.statusCode).toBe(400);
        expect(result.json()).toEqual({ error: { code } });
        expect(store.list(scope)).toEqual([]);
      } else {
        expect(result.statusCode).toBe(200);
        expect(store.read(scope, "crm").draft).toEqual(compileCustomConnectorDraft(input));
      }
    };
    await check({ "/ok": { get: {} }, "/skip": { head: {} } }, "CUSTOM_PARTIAL_DRAFT");
    await check({ "/skip": { trace: {} } }, "CUSTOM_EMPTY_DRAFT");
    await check({ "/ok": { get: {} } }, null);
  } finally {
    await app.close();
    db.close();
  }
});
