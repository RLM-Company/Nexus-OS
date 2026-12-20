import Fastify from "fastify";
import { expect, it, vi } from "vitest";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import type { McpRouteDependencies } from "../src/mcp-routes.js";
import { compileCustomConnectorDraft } from "../src/integrations/custom-connector-draft.js";
import {
  compileConnectorBuilderProposal,
  type ConnectorBuilderInput
} from "../src/integrations/custom-connector-builder.js";
import { CustomConnectorBuilder } from "../src/integrations/custom-connector-builder-service.js";
import { registerCustomConnectorBuilderRoutes } from "../src/integrations/custom-connector-builder-routes.js";

const input: ConnectorBuilderInput = {
  connector_id: "crm",
  base_url: "https://api.example.com",
  documentation:
    "GET /contacts/{id}\nThe id is a required string.\nPOST /contacts\nJSON body name string.",
  auth: { kind: "api_key", name: "X-API-Key" }
};
const proposal = () => ({
  operations: [
    {
      method: "GET",
      path: "/contacts/{id}",
      evidence: "GET /contacts/{id}",
      parameters: [{ name: "id", in: "path", type: "string", required: true }],
      body: null
    },
    {
      method: "POST",
      path: "/contacts",
      evidence: "POST /contacts",
      parameters: [],
      body: { required: true, fields: [{ name: "name", type: "string", required: true }] }
    }
  ]
});
const scope = { owner_id: "owner-a", project_id: "project-a" };

it("creates a deterministic inert document with exact evidence and owner-selected destination and auth", () => {
  const result = compileConnectorBuilderProposal(input, proposal());
  expect(result.draft.operations).toHaveLength(2);
  expect(result.draft.operations.every((op) => !op.enabled && op.confirmation_required)).toBe(true);
  expect(result.draft.operations[0]?.exact_auth).toEqual({ kind: "api_key", name: "x-api-key" });
  expect(result.draft).toEqual(
    compileCustomConnectorDraft({
      connectorId: input.connector_id,
      baseUrl: input.base_url,
      document: result.document
    })
  );
  expect(result.semantic_parameters_verified).toBe(false);
  expect(result.activation_authorized).toBe(false);
  expect(result.evidence[0]?.excerpt).toBe("GET /contacts/{id}");
  expect(
    compileConnectorBuilderProposal(
      { ...input, auth: { kind: "unknown" } },
      proposal()
    ).draft.operations.every((op) => op.exact_auth === null)
  ).toBe(true);
});

it("rejects invented endpoints, ungrounded evidence, duplicate methods and injected auth or code", () => {
  expect(() =>
    compileConnectorBuilderProposal(input, { ...proposal(), base_url: "https://other.example.com" })
  ).toThrow("CUSTOM_BUILDER_INVALID");
  const original = proposal().operations[0]!;
  for (const changed of [
    { ...original, path: "/contacts" },
    { ...original, evidence: "GET /invented" },
    { ...original, auth: "none" },
    { ...original, parameters: [{ name: "api_key", in: "query", type: "string", required: true }] }
  ])
    expect(() => compileConnectorBuilderProposal(input, { operations: [changed] })).toThrow();
  expect(() =>
    compileConnectorBuilderProposal(input, { operations: [original, original] })
  ).toThrow("CUSTOM_BUILDER_DUPLICATE_OPERATION");
});

it("requires consent, respects one active request and suppresses late proposals on owner quiesce", async () => {
  let finish: ((value: string) => void) | undefined;
  const transport = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      })
  );
  let epoch = 1;
  const builder = new CustomConnectorBuilder(
    transport,
    () => epoch,
    () => true
  );
  const signal = new AbortController().signal;
  await expect(builder.generate(scope, input, false, signal)).rejects.toThrow(
    "CUSTOM_BUILDER_DENIED"
  );
  const active = builder.generate(scope, input, true, signal);
  const rejected = expect(active).rejects.toThrow("CUSTOM_BUILDER_CANCELLED");
  await Promise.resolve();
  await expect(builder.generate(scope, input, true, signal)).rejects.toThrow("CUSTOM_BUILDER_BUSY");
  expect(transport).toHaveBeenCalledTimes(1);
  epoch = 2;
  const drained = builder.quiesce(scope.owner_id);
  finish!(JSON.stringify(proposal()));
  await rejected;
  await drained;
  await builder.stop();
  expect(builder.available(scope)).toBe(false);
});

it("routes deny cross-origin, other owners and missing consent, and return no-store proposals", async () => {
  const app = Fastify();
  let owner = "owner-a";
  const origin = "https://kosmora.example";
  const transport = vi.fn(() => Promise.resolve(JSON.stringify(proposal())));
  const builder = new CustomConnectorBuilder(
    transport,
    () => 1,
    () => true
  );
  registerCustomConnectorBuilderRoutes(
    app,
    {
      origin,
      ownerActive: () => true,
      identityFor: () => ({ ...LOCAL_DEVELOPMENT_IDENTITY, owner_id: owner, actor_id: owner }),
      projects: {
        getProject: (project: string, actor: string) =>
          project === "project-a" && actor === "owner-a" ? { id: project } : null
      } as unknown as NonNullable<McpRouteDependencies["projects"]>
    },
    builder
  );
  const url = "/api/v1/projects/project-a/integrations/custom/builder";
  const payload = { ...input, consent: true, public_documentation_only: true };
  const call = (from = origin, body: object = payload) =>
    app.inject({ method: "POST", url, headers: { origin: from }, payload: body });
  try {
    expect((await call("https://other.example")).statusCode).toBe(403);
    owner = "owner-b";
    expect((await call()).statusCode).toBe(404);
    owner = "owner-a";
    expect((await call(origin, { ...payload, consent: false })).statusCode).toBe(400);
    expect(transport).not.toHaveBeenCalled();
    const response = await call();
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toMatchObject({
      activation_authorized: false,
      draft: { execution_enabled: false }
    });
    expect(transport).toHaveBeenCalledTimes(1);
  } finally {
    await builder.stop();
    await app.close();
  }
});
