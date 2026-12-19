import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import type { ConnectorBuilderInput } from "./custom-connector-builder.js";
import type { CustomConnectorBuilder } from "./custom-connector-builder-service.js";

type Params = { projectId: string };
const params = Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 128 }) });
const path = "/api/v1/projects/:projectId/integrations/custom/builder";
// Avoid AJV removeAdditional stripping an API-key header while trying a different union arm.
const auth = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("none"),
      Type.Literal("bearer"),
      Type.Literal("unknown"),
      Type.Literal("api_key")
    ]),
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 64 }))
  },
  { additionalProperties: false }
);

export function registerCustomConnectorBuilderRoutes(
  app: FastifyInstance,
  deps: Pick<McpRouteDependencies, "origin" | "projects" | "ownerActive" | "identityFor">,
  builder?: CustomConnectorBuilder
) {
  const origin = new URL(deps.origin).origin;
  const scope = (req: FastifyRequest<{ Params: Params }>, reply: FastifyReply) => {
    reply.header("Cache-Control", "private, no-store");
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
    return { owner_id: identity.owner_id, project_id: req.params.projectId };
  };
  app.get<{ Params: Params }>(path, { schema: { params } }, (req, reply) => {
    const owned = scope(req, reply);
    if (!owned) return;
    return {
      available: builder?.available(owned) ?? false,
      proposal_only: true,
      model_usage: "accounted_gateway"
    };
  });
  app.post<{
    Params: Params;
    Body: ConnectorBuilderInput & { consent: true; public_documentation_only: true };
  }>(
    path,
    {
      bodyLimit: 160_000,
      schema: {
        params,
        body: Type.Object(
          {
            connector_id: Type.String({ minLength: 1, maxLength: 64 }),
            base_url: Type.String({ minLength: 1, maxLength: 512 }),
            documentation: Type.String({ minLength: 8, maxLength: 24_000 }),
            auth,
            consent: Type.Literal(true),
            public_documentation_only: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    async (req, reply) => {
      const owned = scope(req, reply);
      if (!owned) return;
      if (req.headers.origin !== origin)
        return reply.code(403).send({ error: { code: "CUSTOM_ORIGIN_DENIED" } });
      if (!builder) return reply.code(503).send({ error: { code: "CUSTOM_BUILDER_UNAVAILABLE" } });
      const controller = new AbortController();
      const abort = () => {
        if (!reply.raw.writableEnded) controller.abort();
      };
      req.raw.once("aborted", abort);
      reply.raw.once("close", abort);
      try {
        const { consent, public_documentation_only, ...input } = req.body;
        if (public_documentation_only !== true) throw Error("CUSTOM_BUILDER_DENIED");
        const result = await builder.generate(owned, input, consent, controller.signal);
        if (!controller.signal.aborted) return reply.send(result);
      } catch (error) {
        if (controller.signal.aborted) return;
        const code =
          error instanceof Error && /^CUSTOM_[A-Z0-9_]+$/u.test(error.message)
            ? error.message
            : "CUSTOM_BUILDER_GENERATION_FAILED";
        return reply
          .code(
            code === "CUSTOM_BUILDER_DENIED"
              ? 403
              : code === "CUSTOM_BUILDER_BUSY"
                ? 409
                : code === "CUSTOM_BUILDER_CANCELLED"
                  ? 408
                  : code === "CUSTOM_BUILDER_GENERATION_FAILED"
                    ? 502
                    : 400
          )
          .send({ error: { code } });
      } finally {
        req.raw.off("aborted", abort);
        reply.raw.off("close", abort);
      }
    }
  );
}
