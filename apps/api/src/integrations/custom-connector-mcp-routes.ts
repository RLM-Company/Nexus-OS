import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import type { CustomMcpStore } from "./custom-connector-mcp-store.js";
import type { CustomMcpExecution } from "./custom-connector-mcp-execution.js";

const projectId = Type.String({ minLength: 1, maxLength: 128 });
const params = Type.Object({
  projectId,
  connectorId: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" })
});
const generation = Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
const revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const sha = Type.String({ pattern: "^[a-f0-9]{64}$" });
const tool = Type.String({ pattern: "^[A-Za-z0-9_.-]{1,128}$" });
const versionFields = { generation, revision };
const planFields = {
  ...versionFields,
  action: Type.Union([Type.Literal("discover"), Type.Literal("call")]),
  tool: Type.Optional(tool),
  arguments: Type.Optional(Type.Unknown())
};
type ProjectParams = { projectId: string };
type Params = ProjectParams & { connectorId: string };
type Version = { generation: string; revision: number };
type Plan = Version & { action: "discover" | "call"; tool?: string; arguments?: unknown };
const body = (fields: Parameters<typeof Type.Object>[0]) =>
  Type.Object(fields, { additionalProperties: false });
const base = "/api/v1/projects/:projectId/integrations/custom-mcp";

export function registerCustomMcpRoutes(
  app: FastifyInstance,
  deps: Pick<
    McpRouteDependencies,
    "origin" | "projects" | "identityFor" | "ownerActive" | "stop"
  > & {
    assertSessionCurrent?: (request: FastifyRequest) => void;
  },
  store: CustomMcpStore,
  execution: CustomMcpExecution
) {
  const origin = new URL(deps.origin).origin;
  const scope = (
    request: FastifyRequest,
    reply: FastifyReply,
    project: string,
    mutate: boolean
  ) => {
    reply.header("Cache-Control", "private, no-store");
    if (mutate && request.headers.origin !== origin) {
      reply.code(403).send({ error: { code: "CUSTOM_MCP_ORIGIN_DENIED" } });
      return null;
    }
    const identity = deps.identityFor(request);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      !deps.ownerActive(identity.owner_id) ||
      !deps.projects?.getProject(project, identity.owner_id)
    ) {
      reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      return null;
    }
    if (
      mutate &&
      (identity.assurance !== "multi_factor" ||
        request.headers["x-kosmora-integration-consent"] !== "explicit")
    ) {
      reply.code(403).send({ error: { code: "CUSTOM_MFA_AND_CONSENT_REQUIRED" } });
      return null;
    }
    return { ownerId: identity.owner_id, projectId: project };
  };
  const error = (reply: FastifyReply, value: unknown) => {
    const code =
      value instanceof Error && /^CUSTOM_[A-Z0-9_]+$/u.test(value.message)
        ? value.message
        : "CUSTOM_MCP_REQUEST_FAILED";
    return reply.code(code === "CUSTOM_MCP_NOT_FOUND" ? 404 : 409).send({ error: { code } });
  };
  app.get<{ Params: ProjectParams }>(
    base,
    { schema: { params: Type.Object({ projectId }) } },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, false);
      if (!owned) return;
      try {
        return { items: store.list(owned) };
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  const path = base + "/:connectorId";
  app.get<{ Params: Params }>(path, { schema: { params } }, (req, reply) => {
    const owned = scope(req, reply, req.params.projectId, false);
    if (!owned) return;
    try {
      return store.read(owned, req.params.connectorId);
    } catch (value) {
      return error(reply, value);
    }
  });
  app.put<{
    Params: Params;
    Body: {
      endpoint: string;
      bearer: string | null;
      expected_generation: string | null;
      lifetime_seconds: number;
      max_calls: number;
    };
  }>(
    path,
    {
      bodyLimit: 16_384,
      schema: {
        params,
        body: body({
          endpoint: Type.String({ minLength: 1, maxLength: 512 }),
          bearer: Type.Union([Type.Null(), Type.String({ minLength: 1, maxLength: 4096 })]),
          expected_generation: Type.Union([Type.Null(), generation]),
          lifetime_seconds: Type.Integer({ minimum: 60, maximum: 86400 }),
          max_calls: Type.Integer({ minimum: 1, maximum: 100 })
        })
      }
    },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      if (!deps.stop || deps.stop.getBlockingStop(owned.projectId, owned.ownerId))
        return reply.code(409).send({ error: { code: "CUSTOM_MCP_STOPPED" } });
      try {
        return store.save(owned, req.params.connectorId, req.body);
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{ Params: Params; Body: Version & { catalog_sha256: string; tools: string[] } }>(
    path + "/approve",
    {
      bodyLimit: 8192,
      schema: {
        params,
        body: body({
          ...versionFields,
          catalog_sha256: sha,
          tools: Type.Array(tool, { maxItems: 32, uniqueItems: true })
        })
      }
    },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      if (!deps.stop || deps.stop.getBlockingStop(owned.projectId, owned.ownerId))
        return reply.code(409).send({ error: { code: "CUSTOM_MCP_STOPPED" } });
      try {
        return store.approve(
          owned,
          req.params.connectorId,
          req.body,
          req.body.catalog_sha256,
          req.body.tools
        );
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{ Params: Params; Body: { generation: string } }>(
    path + "/revoke",
    { bodyLimit: 1024, schema: { params, body: body({ generation }) } },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      try {
        return execution.revoke(owned, req.params.connectorId, req.body.generation);
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{ Params: Params; Body: Plan }>(
    path + "/preview",
    { bodyLimit: 24_576, schema: { params, body: body(planFields) } },
    (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      try {
        return execution.preview(owned, req.params.connectorId, req.body);
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{ Params: Params; Body: Plan & { request_id: string; reviewed_plan_sha256: string } }>(
    path + "/invoke",
    {
      bodyLimit: 24_576,
      schema: {
        params,
        body: body({
          ...planFields,
          request_id: generation,
          reviewed_plan_sha256: sha
        })
      }
    },
    async (req, reply) => {
      const owned = scope(req, reply, req.params.projectId, true);
      if (!owned) return;
      try {
        return await execution.invoke(owned, req.params.connectorId, req.body, () =>
          deps.assertSessionCurrent?.(req)
        );
      } catch (value) {
        return error(reply, value);
      }
    }
  );
}
