import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import { connectorToolId, type ConnectorRegistry } from "@cosmora/tool-runtime";
import type { McpRouteDependencies } from "./mcp-routes.js";
import {
  SERVICE_CONNECTORS,
  operationRequest,
  type ServiceConnection
} from "./service-integrations.js";
import { integrationArgumentHash } from "./integration-request-key.js";
import type { ServiceAccounts } from "./integrations/oauth-runtime.js";
import type { ServiceId } from "./service-integrations.js";
import { registerServiceOAuthRoutes } from "./integrations/oauth-routes.js";
import type { ServiceToolAccess } from "./integrations/chat-tools.js";
import { serviceSourceForModel } from "./integrations/model-source.js";

export function registerServiceIntegrationRoutes(
  app: FastifyInstance,
  registry: ConnectorRegistry | undefined,
  dependencies: McpRouteDependencies,
  connections: readonly ServiceConnection[] = [],
  accounts?: ServiceAccounts
): ServiceToolAccess {
  const { projects, stop, identityFor } = dependencies,
    origin = new URL(dependencies.origin).origin;
  const stopped = (project: string, owner: string) =>
    !dependencies.ownerActive(owner) || Boolean(stop?.getBlockingStop(project, owner));
  const enabled = Boolean(registry && projects && stop);
  // Volatile evidence only. Never persist credentials, arguments or response content.
  const successfulReads = new Map<string, string>();
  const readKey = (link: ServiceConnection) =>
    integrationArgumentHash([link.ownerId, link.projectId, link.service, link.revision]);
  accounts?.setExecutionGuard(
    (scope) =>
      enabled &&
      Boolean(projects?.getProject(scope.projectId, scope.ownerId)) &&
      !stopped(scope.projectId, scope.ownerId)
  );
  const connectionFor = (ownerId: string, projectId: string, service: string) => {
    if (stopped(projectId, ownerId)) return;
    const scope = { ownerId, projectId, service: service as ServiceId };
    if (accounts?.store.row(scope)) return accounts.connection(scope);
    return connections.find(
      (item) => item.ownerId === ownerId && item.projectId === projectId && item.service === service
    );
  };
  registry?.register(SERVICE_CONNECTORS);
  if (enabled && registry)
    for (const descriptor of SERVICE_CONNECTORS)
      for (const operation of descriptor.operations) {
        if (!accounts && !connections.some((connection) => connection.service === descriptor.id))
          continue;
        registry.bindTransport(connectorToolId(descriptor.id, operation.id), {
          // Only the internal mail workflow can supply this callback. It enforces
          // owner/project, the current Google grant and fixed read endpoints.
          validateScopedExecution: (input, verdict) =>
            (descriptor.id === "gmail" || descriptor.id === "google-calendar") &&
            typeof (input as { receivePrivateRead?: unknown })?.receivePrivateRead === "function" &&
            verdict.evaluated_capabilities.every(
              (entry) =>
                entry.mode !== "SCOPED" || (!entry.scope.length && !entry.conditions.length)
            ),
          async execute(input, context) {
            const connection = connectionFor(context.actorId, context.projectId, descriptor.id);
            const envelope = input as {
              revision: string;
              arguments: unknown;
              chat?: boolean;
              receivePrivateRead?: (value: unknown) => void;
            };
            if (
              !connection ||
              connection.revision !== envelope.revision ||
              !projects?.getProject(context.projectId, connection.ownerId) ||
              stopped(context.projectId, connection.ownerId) ||
              (envelope.chat &&
                accounts?.store.row({
                  ownerId: context.actorId,
                  projectId: context.projectId,
                  service: descriptor.id as ServiceId
                })?.chat_enabled !== 1)
            )
              throw Error("SERVICE_UNAVAILABLE");
            const result = await connection.execute(operation.id, envelope.arguments);
            if (stopped(context.projectId, connection.ownerId)) throw Error("SERVICE_STOPPED");
            if (envelope.receivePrivateRead) {
              // Koswork only persists the encrypted brief. The shared policy log gets a receipt.
              envelope.receivePrivateRead(result);
              return { private_read: true };
            }
            return result;
          }
        });
      }
  const path = "/api/v1/projects/:projectId/integrations/services";
  const invoke = async (
    ownerId: string,
    projectId: string,
    connection: ServiceConnection,
    operation: string,
    args: Record<string, unknown>,
    requestId: string,
    chat = false,
    receivePrivateRead?: (value: unknown) => void
  ) => {
    const current = () =>
      connectionFor(ownerId, projectId, connection.service)?.revision === connection.revision &&
      (!chat ||
        accounts?.store.row({ ownerId, projectId, service: connection.service })?.chat_enabled ===
          1);
    if (!enabled || !registry || !projects?.getProject(projectId, ownerId) || !current())
      throw Error("SERVICE_UNAVAILABLE");
    operationRequest(connection.service, operation, args);
    const outcome = await registry.invoke({
      toolId: connectorToolId(connection.service, operation),
      projectId,
      actorId: ownerId,
      objectIds: [
        projectId,
        "service:" + connection.service,
        "revision:" + connection.revision,
        "arguments:" + integrationArgumentHash(args)
      ],
      purpose: `Read connected ${connection.service} ${operation}`,
      idempotencyKey: `service:${connection.service}:${operation}:${requestId}`,
      input: {
        revision: connection.revision,
        arguments: args,
        chat,
        ...(receivePrivateRead ? { receivePrivateRead } : {})
      }
    });
    if (!current()) throw Error("SERVICE_CONNECTION_CHANGED");
    if (outcome.status === "EXECUTED" && !outcome.replayed) {
      const key = readKey(connection);
      successfulReads.delete(key);
      if (successfulReads.size >= 2048)
        successfulReads.delete(successfulReads.keys().next().value as string);
      successfulReads.set(key, new Date().toISOString());
    }
    return outcome;
  };
  registerServiceOAuthRoutes(
    app,
    accounts,
    dependencies,
    async ({ ownerId, projectId }, stage, steps) => {
      if (!accounts) throw Error("SERVICE_RECONNECT_REQUIRED");
      const batch = steps.map(({ service, operation, args }) => {
        const connection = accounts.connection({ ownerId, projectId, service });
        if (!connection) throw Error("SERVICE_RECONNECT_REQUIRED");
        return { connection, operation, args };
      });
      // Bind each single-use approval to both accounts and the exact batch. Never reuse
      // succeeded reads across previews or dispatches, including a retry after a conflict.
      const prefix =
        "meeting:" +
        integrationArgumentHash([
          ownerId,
          projectId,
          stage,
          steps,
          batch.map((item) => item.connection.revision)
        ]) +
        ":";
      const pending = accounts.store.db.prepare(
        `SELECT p.idempotency_key AS key, p.status
         FROM policy_operations p JOIN confirmation_requests c ON c.confirmation_id=p.confirmation_id
         WHERE p.project_id=? AND p.actor_id=? AND p.idempotency_key GLOB ?
           AND p.status IN ('WAITING_CONFIRMATION','READY') AND c.status IN ('PENDING','APPROVED')
           AND c.expires_at > ? ORDER BY p.created_at DESC LIMIT 1`
      );
      const at = new Date().toISOString();
      const reads = batch.map(({ connection, operation, args }) => {
        const base = "service:" + connection.service + ":" + operation + ":";
        const row = pending.get(projectId, ownerId, base + prefix + "*", at);
        return {
          connection,
          operation,
          args,
          waiting: row?.status === "WAITING_CONFIRMATION",
          key: row ? String(row.key).slice(base.length) : prefix + randomUUID()
        };
      });
      // Don't spend a ready permission while the other read still awaits a decision.
      if (reads.some((r) => r.waiting)) throw Error("SERVICE_READ_WAITING");
      const results = await Promise.allSettled(
        reads.map(async ({ connection, operation, args, key }) => {
          let observation: unknown;
          const result = await invoke(
            ownerId,
            projectId,
            connection,
            operation,
            args,
            key,
            false,
            (data) => {
              observation = data;
            }
          );
          if (result.status === "WAITING_CONFIRMATION") throw Error("SERVICE_READ_WAITING");
          if (result.status !== "EXECUTED" || result.replayed || observation === undefined)
            throw Error("SERVICE_READ_NOT_APPROVED");
          return observation;
        })
      );
      return results.map((r) => {
        if (r.status === "rejected") throw r.reason;
        return r.value;
      });
    }
  );
  const params = Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 128 }) });
  app.get<{ Params: { projectId: string } }>(path, { schema: { params } }, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request),
      project = request.params.projectId;
    if (identity.actor_kind !== "owner" || !projects?.getProject(project, identity.owner_id))
      return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
    return {
      stopped: stopped(project, identity.owner_id),
      services: SERVICE_CONNECTORS.map((service) => {
        const connection = enabled
          ? connectionFor(identity.owner_id, project, service.id)
          : undefined;
        return {
          id: service.id,
          app: service.app,
          configured: Boolean(connection),
          last_success_at: connection ? (successfulReads.get(readKey(connection)) ?? null) : null,
          ...(accounts
            ? {
                account: accounts.state({
                  ownerId: identity.owner_id,
                  projectId: project,
                  service: service.id as ServiceId
                })
              }
            : {}),
          operations: service.operations.map((operation) => ({
            id: operation.id,
            kind: operation.kind
          }))
        };
      })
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
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "SERVICE_STOPPED" } });
      const connection = connectionFor(identity.owner_id, project, request.params.serviceId);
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
      try {
        operationRequest(connection.service, request.params.operationId, request.body.arguments);
        integrationArgumentHash(request.body.arguments);
      } catch {
        return reply.code(400).send({ error: { code: "SERVICE_INVALID_INPUT" } });
      }
      const outcome = await invoke(
        identity.owner_id,
        project,
        connection,
        request.params.operationId,
        request.body.arguments,
        request.body.request_id
      );
      if (stopped(project, identity.owner_id))
        return reply.code(409).send({ error: { code: "SERVICE_STOPPED" } });
      const common = { status: outcome.status, operation_id: outcome.verdict.operation_id };
      if (outcome.status === "EXECUTED")
        return { ...common, result: outcome.result, replayed: outcome.replayed };
      if (outcome.status === "WAITING_CONFIRMATION") return common;
      return reply.code(outcome.status === "DENIED" ? 403 : 409).send(common);
    }
  );
  return {
    forChat(ownerId, projectId) {
      if (
        !enabled ||
        !accounts ||
        !projects?.getProject(projectId, ownerId) ||
        stopped(projectId, ownerId)
      )
        return [];
      return SERVICE_CONNECTORS.flatMap((service) => {
        const scope = { ownerId, projectId, service: service.id as ServiceId };
        if (accounts.store.row(scope)?.chat_enabled !== 1) return [];
        const connection = connectionFor(ownerId, projectId, service.id);
        if (!connection) return [];
        return service.operations.map((operation) => {
          const names =
            service.id === "google-tasks" || service.id === "microsoft-teams"
              ? []
              : operation.id === "read"
                ? ["id"]
                : service.id === "outlook-calendar"
                  ? []
                  : service.id === "outlook-mail"
                    ? ["query"]
                    : service.id === "google-calendar"
                      ? ["query", "time_min", "time_max", "cursor"]
                      : ["query", "cursor"];
          const required =
            operation.id === "read" ? ["id"] : operation.id === "search" ? ["query"] : [];
          return {
            active: () =>
              Boolean(projects?.getProject(projectId, ownerId)) &&
              !stopped(projectId, ownerId) &&
              accounts.store.row(scope)?.chat_enabled === 1 &&
              accounts.store.row(scope)?.connection_id === connection.revision,
            definition: {
              type: "function" as const,
              function: {
                name: `service_${service.id.replaceAll("-", "_")}_${operation.id}`,
                description: `Read ${service.app}: ${operation.id}. Returns one page; use returned IDs for reading messages, cursors for further pages. Calendar dates must be RFC3339. Notion searches titles, not page bodies.`,
                parameters: {
                  type: "object",
                  properties: Object.fromEntries(names.map((name) => [name, { type: "string" }])),
                  required,
                  additionalProperties: false
                }
              }
            },
            invoke: async (args: Record<string, unknown>, requestId: string) => {
              const outcome = await invoke(
                ownerId,
                projectId,
                connection,
                operation.id,
                args,
                requestId,
                true
              );
              return {
                status: outcome.status,
                operation_id: outcome.verdict.operation_id,
                ...(outcome.status === "EXECUTED"
                  ? {
                      result: serviceSourceForModel(service.id, operation.id, outcome.result),
                      replayed: outcome.replayed
                    }
                  : {})
              };
            }
          };
        });
      });
    }
  };
}
