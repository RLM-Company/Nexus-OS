import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { connectorToolId, type ConnectorRegistry } from "@cosmora/tool-runtime";
import type { McpRouteDependencies } from "./mcp-routes.js";
import { SERVICE_CONNECTORS, type ServiceConnection } from "./service-integrations.js";
import { integrationArgumentHash } from "./integration-request-key.js";

export function registerServiceIntegrationRoutes(
  app: FastifyInstance,
  registry: ConnectorRegistry | undefined,
  dependencies: McpRouteDependencies,
  connections: readonly ServiceConnection[] = []
) {
  const { projects, stop, identityFor } = dependencies,
    origin = new URL(dependencies.origin).origin;
  const stopped = (project: string, owner: string) =>
    !dependencies.ownerActive(owner) || Boolean(stop?.getBlockingStop(project, owner));
  const enabled = Boolean(registry && projects && stop);
  registry?.register(SERVICE_CONNECTORS);
  if (enabled && registry)
    for (const descriptor of SERVICE_CONNECTORS)
      for (const operation of descriptor.operations) {
        if (!connections.some((connection) => connection.service === descriptor.id)) continue;
        registry.bindTransport(connectorToolId(descriptor.id, operation.id), {
          async execute(input, context) {
            const connection = connections.find(
              (item) =>
                item.service === descriptor.id &&
                item.projectId === context.projectId &&
                item.ownerId === context.actorId
            );
            if (
              !connection ||
              !projects?.getProject(context.projectId, connection.ownerId) ||
              stopped(context.projectId, connection.ownerId)
            )
              throw Error("SERVICE_UNAVAILABLE");
            const result = await connection.execute(operation.id, input);
            if (stopped(context.projectId, connection.ownerId)) throw Error("SERVICE_STOPPED");
            return result;
          }
        });
      }
  const path = "/api/v1/projects/:projectId/integrations/services";
  const params = Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 128 }) });
  app.get<{ Params: { projectId: string } }>(path, { schema: { params } }, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request),
      project = request.params.projectId;
    if (identity.actor_kind !== "owner" || !projects?.getProject(project, identity.owner_id))
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
    return {
      stopped: stopped(project, identity.owner_id),
      services: SERVICE_CONNECTORS.map((service) => ({
        id: service.id,
        app: service.app,
        configured:
          enabled &&
          connections.some(
            (item) =>
              item.projectId === project &&
              item.ownerId === identity.owner_id &&
              item.service === service.id
          ),
        operations: service.operations.map((operation) => ({
          id: operation.id,
          kind: operation.kind
        }))
      }))
    };
  });
  app.post<{
    Params: { projectId: string; serviceId: string; operationId: string };
    Body: { request_id: string; arguments: Record<string, unknown> };
  }>(
    path + "/:serviceId/tools/:operationId/call",
    {
      bodyLimit: 20_000,
      schema: {
        params: Type.Object({
          ...params.properties,
          serviceId: Type.String({ pattern: "^[a-z-]{1,64}$" }),
          operationId: Type.String({ pattern: "^[a-z]{1,32}$" })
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
        return reply.code(403).send({ error: { code: "SERVICE_ORIGIN_DENIED" } });
      const identity = identityFor(request),
        project = request.params.projectId;
      if (
        identity.actor_kind !== "owner" ||
        identity.actor_id !== identity.owner_id ||
        !projects?.getProject(project, identity.owner_id)
      )
        return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      const connection = connections.find(
        (item) =>
          item.projectId === project &&
          item.ownerId === identity.owner_id &&
          item.service === request.params.serviceId
      );
      if (!enabled || !registry || !connection)
        return reply.code(503).send({ error: { code: "SERVICE_UNAVAILABLE" } });
      if (
        !SERVICE_CONNECTORS.some(
          (service) =>
            service.id === connection.service &&
            service.operations.some((operation) => operation.id === request.params.operationId)
        )
      )
        return reply.code(404).send({ error: { code: "SERVICE_OPERATION_NOT_ALLOWED" } });
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "SERVICE_STOPPED" } });
      let fingerprint: string;
      try {
        fingerprint = integrationArgumentHash(request.body.arguments);
      } catch {
        return reply.code(400).send({ error: { code: "SERVICE_INVALID_INPUT" } });
      }
      const outcome = await registry.invoke({
        toolId: connectorToolId(connection.service, request.params.operationId),
        projectId: project,
        actorId: identity.actor_id,
        objectIds: [
          project,
          "service:" + connection.service,
          "revision:" + connection.revision,
          "arguments:" + fingerprint
        ],
        purpose: `Read connected ${connection.service} ${request.params.operationId}`,
        idempotencyKey: `service:${connection.service}:${request.params.operationId}:${request.body.request_id}`,
        input: request.body.arguments
      });
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "SERVICE_STOPPED" } });
      const common = { status: outcome.status, operation_id: outcome.verdict.operation_id };
      if (outcome.status === "EXECUTED")
        return { ...common, result: outcome.result, replayed: outcome.replayed };
      if (outcome.status === "WAITING_CONFIRMATION") return common;
      return reply.code(outcome.status === "DENIED" ? 403 : 409).send(common);
    }
  );
}
