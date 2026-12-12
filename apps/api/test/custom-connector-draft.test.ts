import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { McpRouteDependencies } from "../src/mcp-routes.js";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import { registerCustomConnectorDraftRoutes } from "../src/integrations/custom-connector-draft-routes.js";

const input = (document: unknown) => ({
  connectorId: "example-crm",
  baseUrl: "https://api.example.com/v1/",
  document: JSON.stringify(document)
});
const spec = () => ({
  openapi: "3.0.3",
  servers: [{ url: "https://api.example.com/v1" }],
  info: { title: "Not trusted", description: "private-fixture-description" },
  components: {
    securitySchemes: { key: { type: "apiKey", in: "header", name: "X-API-Key" } },
    parameters: {
      Contact: { name: "contact", in: "path", required: true, schema: { type: "string" } }
    },
    schemas: {
      Contact: {
        type: "object",
        additionalProperties: false,
        required: ["name"],
        properties: { name: { type: "string" }, active: { type: "boolean" } }
      }
    }
  },
  security: [{ key: [] }],
  paths: {
    "/contacts/{contact}": {
      parameters: [{ $ref: "#/components/parameters/Contact" }],
      get: {
        parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
        description: "private-fixture-operation"
      },
      patch: {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/Contact" } } }
        }
      }
    }
  }
});

describe("custom connector draft compiler", () => {
  it("compiles path, query, JSON body and auth classification without activation", () => {
    const source = input(spec());
    const draft = compileCustomConnectorDraft(source);
    expect(draft).toEqual(compileCustomConnectorDraft(source));
    expect(draft.base_url).toBe("https://api.example.com/v1");
    expect(draft.operations).toHaveLength(2);
    expect(draft.skipped).toEqual([]);
    expect(draft.operations[0]).toMatchObject({
      method: "GET",
      path: "/contacts/{contact}",
      parameters: [
        { name: "contact", location: "path", required: true, type: "string" },
        { name: "limit", location: "query", required: false, type: "integer" }
      ],
      auth_kinds: ["api_key"],
      confirmation_required: true,
      enabled: false
    });
    expect(draft.operations[1]).toMatchObject({
      method: "PATCH",
      proposed_kind: "write",
      body: {
        required: true,
        fields: [
          { name: "active", type: "boolean", required: false },
          { name: "name", type: "string", required: true }
        ]
      },
      enabled: false
    });
    expect(draft.review_required).toBe(true);
    expect(draft.destination_verified).toBe(false);
    expect(draft.credentials_imported).toBe(false);
    expect(draft.transport_wired).toBe(false);
    expect(draft.execution_enabled).toBe(false);
    expect(draft.draft_sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(JSON.stringify(draft)).not.toContain("private-fixture");
    expect(JSON.stringify(draft)).not.toContain("X-API-Key");
    expect(
      compileCustomConnectorDraft({ ...source, baseUrl: "https://other.example.com" }).draft_sha256
    ).not.toBe(draft.draft_sha256);
  });

  it("compiles the supported Swagger 2 subset", () => {
    const draft = compileCustomConnectorDraft(
      input({
        swagger: "2.0",
        consumes: ["application/json"],
        securityDefinitions: { bearer: { type: "apiKey", name: "Authorization", in: "header" } },
        security: [{ bearer: [] }],
        paths: {
          "/tickets": {
            get: { parameters: [{ name: "limit", in: "query", type: "integer" }] },
            post: {
              parameters: [
                {
                  name: "payload",
                  in: "body",
                  schema: {
                    type: "object",
                    additionalProperties: false,
                    properties: { title: { type: "string" } }
                  }
                }
              ]
            }
          }
        }
      })
    );
    expect(draft.source_format).toBe("swagger-2-json");
    expect(draft.operations.map((op) => op.method)).toEqual(["GET", "POST"]);
    expect(draft.skipped).toEqual([]);
    expect(draft.operations.every((op) => !op.enabled)).toBe(true);
  });

  it("skips unsupported paths, schema constraints, headers, server overrides and methods", () => {
    const draft = compileCustomConnectorDraft(
      input({
        openapi: "3.1.0",
        paths: {
          "/good": { get: {}, head: {} },
          "/bad": {
            get: { parameters: [{ name: "secret", in: "header", schema: { type: "string" } }] }
          },
          "/enum": {
            get: {
              parameters: [{ name: "state", in: "query", schema: { type: "string", enum: ["a"] } }]
            }
          },
          "/redirect": { post: { servers: [{ url: "https://other.example.com" }] } },
          "/missing/{id}": { get: {} },
          "/../outside": { get: {} }
        }
      })
    );
    expect(draft.operations.map((op) => op.path)).toEqual(["/good"]);
    expect(draft.skipped).toHaveLength(6);
    expect(draft.skipped.map((item) => item.reason)).toContain("CUSTOM_OPERATION_SERVER_OVERRIDE");
  });

  it("refuses external references, prototype keys, malformed versions and local destinations", () => {
    const source = input(spec());
    for (const baseUrl of [
      "http://api.example.com",
      "https://127.0.0.1",
      "https://[::1]",
      "https://metadata.google.internal",
      "https://user:pass@api.example.com",
      "https://api.example.com/?key=fixture",
      "https://api.example.com:8443",
      "https://api.example.com/a/../b"
    ])
      expect(() => compileCustomConnectorDraft({ ...source, baseUrl })).toThrow(
        "CUSTOM_BASE_URL_INVALID"
      );
    expect(() =>
      compileCustomConnectorDraft(
        input({ openapi: "3.0.3", paths: { "/test": { $ref: "https://other.example.com/spec" } } })
      )
    ).toThrow("CUSTOM_SPEC_EXTERNAL_REFERENCE");
    expect(() =>
      compileCustomConnectorDraft({
        ...source,
        document: '{"openapi":"3.0.3","paths":{},"__proto__":{}}'
      })
    ).toThrow("CUSTOM_SPEC_FORBIDDEN_KEY");
    expect(() => compileCustomConnectorDraft(input({ openapi: "4.0.0", paths: {} }))).toThrow(
      "CUSTOM_SPEC_VERSION_UNSUPPORTED"
    );
  });

  it("bounds document size and cyclic local references", () => {
    const source = input(spec());
    expect(() => compileCustomConnectorDraft({ ...source, document: "x".repeat(256001) })).toThrow(
      "CUSTOM_DRAFT_INPUT_INVALID"
    );
    const draft = compileCustomConnectorDraft(
      input({
        openapi: "3.0.3",
        components: { parameters: { Self: { $ref: "#/components/parameters/Self" } } },
        paths: { "/test": { get: { parameters: [{ $ref: "#/components/parameters/Self" }] } } }
      })
    );
    expect(draft.operations).toEqual([]);
    expect(draft.skipped[0]?.reason).toBe("CUSTOM_UNSUPPORTED_REFERENCE");
  });
});

describe("custom connector preview route", () => {
  it("allows only the active owning identity and same origin; returns sanitized errors", async () => {
    const app = Fastify();
    let owner = "owner-a";
    let active = true;
    const dependencies: McpRouteDependencies = {
      origin: "https://kosmora.example",
      ownerActive: () => active,
      identityFor: () => ({ ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: owner, actor_id: owner }),
      projects: {
        getProject: (project: string, actor: string) =>
          project === "project-a" && actor === "owner-a" ? { id: project } : null
      } as unknown as NonNullable<McpRouteDependencies["projects"]>
    };
    registerCustomConnectorDraftRoutes(app, dependencies);
    const payload = {
      connector_id: "example-crm",
      base_url: "https://api.example.com",
      document: JSON.stringify(spec())
    };
    const call = (origin = dependencies.origin, body = payload) =>
      app.inject({
        method: "POST",
        url: "/api/v1/projects/project-a/integrations/custom/preview",
        headers: { origin },
        payload: body
      });
    try {
      expect((await call("https://other.example")).statusCode).toBe(403);
      owner = "owner-b";
      expect((await call()).statusCode).toBe(404);
      owner = "owner-a";
      active = false;
      expect((await call()).statusCode).toBe(404);
      active = true;
      const result = await call();
      expect(result.statusCode, result.body).toBe(200);
      expect(result.headers["cache-control"]).toBe("private, no-store");
      expect(result.json()).toMatchObject({ execution_enabled: false, transport_wired: false });
      const invalid = await call(dependencies.origin, {
        ...payload,
        document: "private-malformed-fixture"
      });
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json()).toEqual({ error: { code: "CUSTOM_SPEC_INVALID" } });
      expect(invalid.body).not.toContain("private-malformed-fixture");
    } finally {
      await app.close();
    }
  });
});
