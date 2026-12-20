import type { FastifyInstance } from "fastify";
import type { McpRouteDependencies } from "../mcp-routes.js";

export type CustomConnectorWiring = {
  draft_library: boolean;
  ai_builder: boolean;
  proposal_modes: boolean;
  http: boolean;
  oauth: boolean;
  mcp: boolean;
  catalog: boolean;
};

/** A process wiring inventory, not evidence that any remote service works.
 * No connection, credentials, provider IDs, grants or project data are read.
 */
export function registerCustomConnectorReadiness(
  app: FastifyInstance,
  deps: Pick<McpRouteDependencies, "identityFor" | "ownerActive">,
  wiring: Readonly<CustomConnectorWiring>
) {
  const snapshot = Object.freeze({ ...wiring, oauth: wiring.http && wiring.oauth });
  app.get("/api/v1/integrations/custom-readiness", (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = deps.identityFor(request);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      !deps.ownerActive(identity.owner_id)
    )
      return reply.code(403).send({ error: { code: "CUSTOM_OWNER_REQUIRED" } });
    return {
      format: "kosmora.custom-connector-readiness.v1",
      wiring: snapshot,
      external_execution_requires_confirmation: true,
      network_dispatched: false,
      live_verified: false
    };
  });
}
