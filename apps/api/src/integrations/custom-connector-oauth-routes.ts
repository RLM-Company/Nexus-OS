import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import type { CustomConnectorOAuth } from "./custom-connector-oauth.js";

type Params = { projectId: string; connectorId: string };
type Begin = {
  revision: number;
  draft_sha256: string;
  operations: string[];
  lifetime_seconds: number;
  max_calls: number;
  allow_refresh?: boolean;
};
const params = Type.Object({
  projectId: Type.String({ minLength: 1, maxLength: 128 }),
  connectorId: Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" })
});

export function registerCustomOAuthRoutes(
  app: FastifyInstance,
  deps: Pick<
    McpRouteDependencies,
    "origin" | "projects" | "identityFor" | "ownerActive" | "stop"
  > & {
    assertSessionCurrent?: (request: FastifyRequest) => void;
  },
  oauth: CustomConnectorOAuth
) {
  const origin = new URL(deps.origin).origin;
  const headers = (reply: FastifyReply) =>
    reply
      .header("Cache-Control", "private, no-store")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Content-Type-Options", "nosniff");
  const owner = (
    req: FastifyRequest<{ Params: Params }>,
    reply: FastifyReply,
    stoppingAllowed = false
  ) => {
    headers(reply);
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
      req.headers.origin !== origin ||
      identity.assurance !== "multi_factor" ||
      req.headers["x-kosmora-integration-consent"] !== "explicit"
    ) {
      reply.code(403).send({ error: { code: "CUSTOM_MFA_AND_CONSENT_REQUIRED" } });
      return null;
    }
    if (
      !stoppingAllowed &&
      (!deps.stop || deps.stop.getBlockingStop(req.params.projectId, identity.owner_id))
    ) {
      reply.code(409).send({ error: { code: "CUSTOM_EXECUTION_STOPPED" } });
      return null;
    }
    return {
      scope: { ownerId: identity.owner_id, projectId: req.params.projectId },
      session: identity.session_id
    };
  };
  const path = "/api/v1/projects/:projectId/integrations/custom/:connectorId/oauth";
  app.post<{ Params: Params; Body: Begin }>(
    path + "/begin",
    {
      bodyLimit: 4096,
      schema: {
        params,
        body: Type.Object(
          {
            revision: Type.Integer({ minimum: 1, maximum: 16 }),
            draft_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            operations: Type.Array(Type.String({ pattern: "^op_[a-f0-9]{24}$" }), {
              minItems: 1,
              maxItems: 32,
              uniqueItems: true
            }),
            lifetime_seconds: Type.Integer({ minimum: 60, maximum: 86400 }),
            max_calls: Type.Integer({ minimum: 1, maximum: 100 }),
            allow_refresh: Type.Optional(Type.Boolean())
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      const owned = owner(req, reply);
      if (!owned) return;
      try {
        return oauth.begin(owned.scope, req.params.connectorId, owned.session, req.body);
      } catch (error) {
        const code =
          error instanceof Error && /^CUSTOM_[A-Z0-9_]+$/u.test(error.message)
            ? error.message
            : "CUSTOM_OAUTH_FAILED";
        return reply
          .code(code === "CUSTOM_OAUTH_UNAVAILABLE" ? 503 : 409)
          .send({ error: { code } });
      }
    }
  );
  app.post<{ Params: Params }>(
    path + "/cancel",
    {
      schema: { params }
    },
    (req, reply) => {
      const owned = owner(req, reply, true);
      if (!owned) return;
      oauth.cancel(owned.scope, req.params.connectorId);
      return { cancelled: true };
    }
  );
  app.get<{
    Params: { provider: string };
    Querystring: { state?: string; code?: string; error?: string };
  }>(
    "/api/v1/integrations/custom-oauth/:provider/callback",
    {
      logLevel: "warn",
      schema: {
        params: Type.Object({ provider: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,31}$" }) }),
        querystring: Type.Object({
          state: Type.Optional(Type.String({ maxLength: 43 })),
          code: Type.Optional(Type.String({ maxLength: 2048 })),
          error: Type.Optional(Type.String({ maxLength: 128 }))
        })
      }
    },
    async (req, reply) => {
      headers(reply);
      const identity = deps.identityFor(req);
      let target = origin + "/?custom_oauth=failed";
      try {
        if (
          identity.actor_kind !== "owner" ||
          identity.actor_id !== identity.owner_id ||
          identity.assurance !== "multi_factor" ||
          !deps.ownerActive(identity.owner_id)
        )
          throw Error("CUSTOM_OAUTH_CHANGED");
        const result = await oauth.finish(
          identity.owner_id,
          identity.session_id,
          req.params.provider,
          req.query,
          () => deps.assertSessionCurrent?.(req)
        );
        target =
          origin +
          "/custom-integrations/" +
          encodeURIComponent(result.project_id) +
          "?custom_oauth=" +
          result.status +
          "&connector=" +
          encodeURIComponent(result.connector_id);
      } catch {
        // Never leak provider code, token, state or raw exchange error.
      }
      return reply.code(303).header("Location", target).send();
    }
  );
}
