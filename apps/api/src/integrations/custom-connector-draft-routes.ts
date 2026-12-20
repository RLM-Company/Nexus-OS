import type { FastifyInstance } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import { compileCustomConnectorDraft } from "./custom-connector-draft.js";

/** Preview only: no registry mutation, credential storage, network or execution. */
export function registerCustomConnectorDraftRoutes(
  app: FastifyInstance,
  dependencies: McpRouteDependencies
) {
  const origin = new URL(dependencies.origin).origin;
  app.post<{
    Params: { projectId: string };
    Body: { connector_id: string; base_url: string; document: string };
  }>(
    "/api/v1/projects/:projectId/integrations/custom/preview",
    {
      bodyLimit: 1_600_000,
      schema: {
        params: Type.Object({ projectId: Type.String({ minLength: 1, maxLength: 128 }) }),
        body: Type.Object(
          {
            connector_id: Type.String({ minLength: 1, maxLength: 64 }),
            base_url: Type.String({ minLength: 1, maxLength: 512 }),
            document: Type.String({ minLength: 1, maxLength: 256_000 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (request.headers.origin !== origin)
        return reply.code(403).send({ error: { code: "CUSTOM_ORIGIN_DENIED" } });
      const identity = dependencies.identityFor(request);
      if (
        identity.actor_kind !== "owner" ||
        identity.actor_id !== identity.owner_id ||
        !dependencies.ownerActive(identity.owner_id) ||
        !dependencies.projects?.getProject(request.params.projectId, identity.owner_id)
      )
        return reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      try {
        return compileCustomConnectorDraft({
          connectorId: request.body.connector_id,
          baseUrl: request.body.base_url,
          document: request.body.document
        });
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        return reply.code(400).send({
          error: {
            code: /^CUSTOM_[A-Z0-9_]+$/u.test(code) ? code : "CUSTOM_SPEC_INVALID"
          }
        });
      }
    }
  );
}
