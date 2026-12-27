import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import type { CustomConnectorGrantStore } from "./custom-connector-grant-store.js";
import type { CustomConnectorExecution } from "./custom-connector-execution.js";
import type { CustomConnectorOAuth } from "./custom-connector-oauth.js";

const params = Type.Object({
  projectId: Type.String({ minLength: 1, maxLength: 128 }),
  connectorId: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" })
});
const uuid = Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
const sha = Type.String({ pattern: "^[a-f0-9]{64}$" });
const op = Type.String({ pattern: "^op_[a-f0-9]{24}$" });
const rev = Type.Integer({ minimum: 1, maximum: 16 });
type Params = { projectId: string; connectorId: string };
type Plan = { revision: number; generation: string; operation_id: string; arguments: unknown };
type Grant = {
  check_account?: boolean;
  revision: number;
  draft_sha256: string;
  operations: string[];
  credential: unknown;
  lifetime_seconds: number;
  max_calls: number;
};

export function registerCustomConnectorExecutionRoutes(
  app: FastifyInstance,
  deps: Pick<
    McpRouteDependencies,
    "origin" | "projects" | "identityFor" | "ownerActive" | "stop"
  > & {
    assertSessionCurrent?: (request: FastifyRequest) => void;
  },
  grants: CustomConnectorGrantStore,
  execution: CustomConnectorExecution,
  oauth?: CustomConnectorOAuth
) {
  const base = "/api/v1/projects/:projectId/integrations/custom/:connectorId";
  const origin = new URL(deps.origin).origin;
  const scope = (req: FastifyRequest<{ Params: Params }>, reply: FastifyReply, mutate: boolean) => {
    reply.header("Cache-Control", "private, no-store");
    if (mutate && req.headers.origin !== origin) {
      reply.code(403).send({ error: { code: "CUSTOM_ORIGIN_DENIED" } });
      return null;
    }
    const identity = deps.identityFor(req);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      !deps.ownerActive(identity.owner_id) ||
      !deps.projects?.getProject(req.params.projectId, identity.owner_id)
    ) {
      reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      return null;
    }
    if (
      mutate &&
      (identity.assurance !== "multi_factor" ||
        req.headers["x-kosmora-integration-consent"] !== "explicit")
    ) {
      reply.code(403).send({ error: { code: "CUSTOM_MFA_AND_CONSENT_REQUIRED" } });
      return null;
    }
    return { ownerId: identity.owner_id, projectId: req.params.projectId };
  };
  const error = (reply: FastifyReply, value: unknown) => {
    const code =
      value instanceof Error && /^CUSTOM_[A-Z0-9_]+$/u.test(value.message)
        ? value.message
        : "CUSTOM_EXECUTION_FAILED";
    return reply.code(code === "CUSTOM_CONNECTOR_NOT_FOUND" ? 404 : 409).send({ error: { code } });
  };
  app.get<{ Params: Params }>(base + "/grant", { schema: { params } }, (req, reply) => {
    const owned = scope(req, reply, false);
    if (!owned) return;
    try {
      return execution.connection(owned, req.params.connectorId);
    } catch (value) {
      return error(reply, value);
    }
  });
  app.post<{ Params: Params; Body: Grant }>(
    base + "/grant",
    {
      bodyLimit: 32_768,
      schema: {
        params,
        body: Type.Object(
          {
            revision: rev,
            draft_sha256: sha,
            operations: Type.Array(op, { minItems: 1, maxItems: 32, uniqueItems: true }),
            credential: Type.Unknown(),
            check_account: Type.Optional(Type.Boolean()),
            lifetime_seconds: Type.Integer({ minimum: 60, maximum: 86400 }),
            max_calls: Type.Integer({ minimum: 1, maximum: 100 })
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      const owned = scope(req, reply, true);
      if (!owned) return;
      if (!execution.transportReady())
        return reply.code(503).send({ error: { code: "CUSTOM_EGRESS_UNAVAILABLE" } });
      if (!deps.stop || deps.stop.getBlockingStop(owned.projectId, owned.ownerId))
        return reply.code(409).send({ error: { code: "CUSTOM_EXECUTION_STOPPED" } });
      try {
        deps.assertSessionCurrent?.(req);
        const result = grants.connect(owned, req.params.connectorId, req.body);
        oauth?.cancel(owned, req.params.connectorId);
        return req.body.check_account
          ? execution.connection(owned, req.params.connectorId)
          : result;
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{ Params: Params; Body: { generation: string } }>(
    base + "/grant/revoke",
    {
      bodyLimit: 1024,
      schema: { params, body: Type.Object({ generation: uuid }, { additionalProperties: false }) }
    },
    (req, reply) => {
      const owned = scope(req, reply, true);
      if (!owned) return;
      try {
        const result = grants.revoke(owned, req.params.connectorId, req.body.generation);
        oauth?.cancel(owned, req.params.connectorId);
        execution.abort(owned, req.params.connectorId, req.body.generation);
        return result;
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{ Params: Params; Body: { revision: number; generation: string; provider: string } }>(
    base + "/grant/account",
    {
      bodyLimit: 1024,
      schema: {
        params,
        body: Type.Object(
          {
            revision: rev,
            generation: uuid,
            provider: Type.Union([Type.Literal("GitHub"), Type.Literal("GitLab")])
          },
          { additionalProperties: false }
        )
      }
    },
    async (req, reply) => {
      const owned = scope(req, reply, true);
      if (!owned) return;
      if (!deps.stop || deps.stop.getBlockingStop(owned.projectId, owned.ownerId))
        return reply.code(409).send({ error: { code: "CUSTOM_EXECUTION_STOPPED" } });
      try {
        return await execution.verifyAccount(
          owned,
          req.params.connectorId,
          req.body.revision,
          req.body.generation,
          req.body.provider,
          () => deps.assertSessionCurrent?.(req)
        );
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  const planFields = {
    revision: rev,
    generation: uuid,
    operation_id: op,
    arguments: Type.Unknown()
  };
  app.post<{ Params: Params; Body: Plan }>(
    base + "/call-preview",
    {
      bodyLimit: 80_000,
      schema: { params, body: Type.Object(planFields, { additionalProperties: false }) }
    },
    (req, reply) => {
      const owned = scope(req, reply, true);
      if (!owned) return;
      try {
        return execution.plan(owned, req.params.connectorId, req.body);
      } catch (value) {
        return error(reply, value);
      }
    }
  );
  app.post<{ Params: Params; Body: Plan & { request_id: string; reviewed_plan_sha256: string } }>(
    base + "/call",
    {
      bodyLimit: 80_000,
      schema: {
        params,
        body: Type.Object(
          {
            ...planFields,
            request_id: uuid,
            reviewed_plan_sha256: sha
          },
          { additionalProperties: false }
        )
      }
    },
    async (req, reply) => {
      const owned = scope(req, reply, true);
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
