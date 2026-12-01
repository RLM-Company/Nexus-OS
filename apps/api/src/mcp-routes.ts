import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { parseConnectorDescriptor, type IdentityContext } from "@cosmora/contracts";
import type { EmergencyStopStore, PolicyStore, ProjectStore } from "@cosmora/db";
import { connectorToolId, type ConnectorRegistry } from "@cosmora/tool-runtime";
import { registerMcpDocumentRoutes } from "./mcp-document-routes.js";
import type { McpDiscovery } from "./mcp-discovery.js";
import { integrationArgumentHash } from "./integration-request-key.js";

const descriptor = parseConnectorDescriptor({
  id: "mcp",
  version: 1,
  app: "MCP",
  implementation: "apps/api/src/mcp-discovery.ts",
  auth_kind: "server.token",
  state: "not_connected",
  operations: [
    {
      id: "discover",
      kind: "read",
      summary: "Read the configured MCP server tool names",
      capability_ids: ["integration.private.use"],
      result_checks: ["fresh_observation"]
    }
  ]
});

export interface McpRouteDependencies {
  pilot?: McpDiscovery | undefined;
  projects?: ProjectStore | undefined;
  policy?: PolicyStore | undefined;
  stop?: EmergencyStopStore | undefined;
  origin: string;
  ownerActive: (ownerId: string) => boolean;
  identityFor: (request: FastifyRequest) => IdentityContext;
}

export function registerMcpRoutes(
  app: FastifyInstance,
  registry: ConnectorRegistry | undefined,
  dependencies: McpRouteDependencies
) {
  const { pilot, projects, stop, identityFor } = dependencies;
  const origin = new URL(dependencies.origin).origin;
  const toolId = connectorToolId(descriptor.id, "discover");
  const configured = Boolean(pilot && registry && projects && stop);
  const stopped = (project: string, owner: string) =>
    !dependencies.ownerActive(owner) || Boolean(stop?.getBlockingStop(project, owner));
  if (registry && pilot && configured) {
    registry.register([
      {
        ...descriptor,
        operations: [
          ...descriptor.operations,
          ...(pilot.callTool
            ? (pilot.approvedTools ?? []).map((tool) => ({
                id: tool.id,
                kind: tool.kind,
                summary: `Call configured MCP tool ${tool.name}`,
                capability_ids:
                  tool.kind === "read"
                    ? (["integration.private.use", "context.project.read"] as const)
                    : ([
                        "integration.private.use",
                        "workspace.write",
                        "external.communicate"
                      ] as const),
                result_checks: ["fresh_observation"] as const
              }))
            : [])
        ].map((operation) => ({
          ...operation,
          capability_ids: [...operation.capability_ids],
          result_checks: [...operation.result_checks]
        }))
      }
    ]);
    if (pilot.callTool)
      for (const tool of pilot.approvedTools ?? []) {
        registry.bindTransport(connectorToolId("mcp", tool.id), {
          requiresConfirmation: tool.kind === "write",
          async execute(input, context) {
            if (context.projectId !== pilot.projectId || context.actorId !== pilot.ownerId)
              throw Error("MCP_SCOPE_DENIED");
            if (stopped(pilot.projectId, pilot.ownerId)) throw Error("MCP_STOPPED");
            const result = await pilot.callTool!(tool.id, input as Record<string, unknown>);
            if (stopped(pilot.projectId, pilot.ownerId)) throw Error("MCP_STOPPED");
            return result;
          }
        });
      }
    registry.bindTransport(toolId, {
      async execute() {
        if (stopped(pilot.projectId, pilot.ownerId)) throw new Error("MCP_STOPPED");
        const result = await pilot.discover();
        if (stopped(pilot.projectId, pilot.ownerId)) throw new Error("MCP_STOPPED");
        return result;
      }
    });
  }

  type Params = { projectId: string };
  const params = Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 128 }) });
  const path = "/api/v1/projects/:projectId/integrations/mcp";
  const owned = (request: FastifyRequest<{ Params: Params }>) => {
    const identity = identityFor(request);
    return identity.actor_kind === "owner" &&
      projects?.getProject(request.params.projectId, identity.owner_id)
      ? identity
      : null;
  };
  const enabled = (project: string, owner: string) =>
    configured && project === pilot?.projectId && owner === pilot.ownerId;

  registerMcpDocumentRoutes(app, {
    path,
    registry,
    pilot,
    projects,
    owned,
    enabled,
    stopped,
    origin,
    ownerActive: dependencies.ownerActive,
    policy: dependencies.policy
  });

  app.get<{ Params: Params }>(path, { schema: { params } }, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = owned(request);
    if (!identity) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
    const project = request.params.projectId;
    return {
      configured: enabled(project, identity.owner_id),
      ...(pilot?.callTool && enabled(project, identity.owner_id)
        ? { approved_tools: pilot.approvedTools ?? [] }
        : {}),
      stopped: stopped(project, identity.owner_id),
      ...(pilot?.document && pilot.readDocument && enabled(project, identity.owner_id)
        ? { document: pilot.document.name, document_id: pilot.documents?.[0]?.id }
        : {}),
      ...(pilot?.documents && pilot.documents.length > 1 && enabled(project, identity.owner_id)
        ? { documents: pilot.documents.map(({ id, name }) => ({ id, name })) }
        : {})
    };
  });
  app.post<{
    Params: Params & { toolId: string };
    Body: { request_id: string; arguments: Record<string, unknown> };
  }>(
    path + "/tools/:toolId/call",
    {
      bodyLimit: 20_000,
      schema: {
        params: Type.Object({
          projectId: Type.String({ minLength: 1, maxLength: 128 }),
          toolId: Type.String({ pattern: "^tool_[a-f0-9]{24}$" })
        }),
        body: Type.Object(
          {
            request_id: Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" }),
            arguments: Type.Record(Type.String(), Type.Unknown())
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (request.headers.origin !== origin)
        return reply.code(403).send({ error: { code: "MCP_ORIGIN_DENIED" } });
      const identity = owned(request);
      if (!identity) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      const project = request.params.projectId;
      if (!pilot?.callTool || !registry || !enabled(project, identity.owner_id))
        return reply.code(503).send({ error: { code: "MCP_UNAVAILABLE" } });
      if (!pilot.approvedTools?.some((tool) => tool.id === request.params.toolId))
        return reply.code(404).send({ error: { code: "MCP_TOOL_NOT_APPROVED" } });
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "MCP_STOPPED" } });
      let fingerprint: string;
      try {
        fingerprint = integrationArgumentHash(request.body.arguments);
      } catch {
        return reply.code(400).send({ error: { code: "MCP_INVALID_ARGUMENTS" } });
      }
      const outcome = await registry.invoke({
        toolId: connectorToolId("mcp", request.params.toolId),
        projectId: project,
        actorId: identity.actor_id,
        objectIds: [
          project,
          "mcp:" + pilot.revision,
          request.params.toolId,
          "arguments:" + fingerprint
        ],
        purpose: "Call an approved MCP integration tool",
        idempotencyKey: `mcp-call:${request.params.toolId}:${request.body.request_id}`,
        input: request.body.arguments
      });
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "MCP_STOPPED" } });
      const common = { status: outcome.status, operation_id: outcome.verdict.operation_id };
      if (outcome.status === "EXECUTED")
        return { ...common, result: outcome.result, replayed: outcome.replayed };
      if (outcome.status === "WAITING_CONFIRMATION") return common;
      return reply.code(outcome.status === "DENIED" ? 403 : 409).send(common);
    }
  );
  app.post<{ Params: Params; Body: { request_id: string } }>(
    path + "/discover",
    {
      bodyLimit: 1024,
      schema: {
        params,
        body: Type.Object(
          {
            request_id: Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" })
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (request.headers.origin !== origin)
        return reply.code(403).send({ error: { code: "MCP_ORIGIN_DENIED" } });
      const identity = owned(request);
      if (!identity) return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      const project = request.params.projectId;
      if (!pilot || !registry || !enabled(project, identity.owner_id))
        return reply.code(503).send({ error: { code: "MCP_UNAVAILABLE" } });
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "MCP_STOPPED" } });
      const result = await registry.invoke<null, Awaited<ReturnType<McpDiscovery["discover"]>>>({
        toolId,
        projectId: project,
        actorId: identity.actor_id,
        objectIds: [project, "mcp:" + pilot.revision],
        purpose: "Read configured MCP tool catalog",
        idempotencyKey: `mcp:${pilot.revision}:${request.body.request_id}`,
        input: null
      });
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "MCP_STOPPED" } });
      if (result.status === "EXECUTED")
        return {
          status: result.status,
          ...result.result,
          operation_id: result.verdict.operation_id
        };
      if (result.status === "WAITING_CONFIRMATION")
        return { status: result.status, operation_id: result.verdict.operation_id };
      return reply.code(result.status === "DENIED" ? 403 : 409).send({
        status: result.status,
        operation_id: result.verdict.operation_id
      });
    }
  );
}
