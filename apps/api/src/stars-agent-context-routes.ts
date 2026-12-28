import { Type } from "typebox";
import { TypeBoxValidatorCompiler, type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import {
  AgentContextError,
  buildAgentContext,
  type AgentContextRequest,
  type AgentKnowledge
} from "@cosmora/core";

/** Owner preview of the context allowed for one current assignment. */
export function registerStarsAgentContextRoutes(options: {
  app: FastifyInstance;
  identityFor: (request: FastifyRequest) => IdentityContext;
  /** Resolves the mission's own business/project/agent from the existing store.
   * Must never trust query/body fields for ownership. */
  resolveMission: (
    ownerId: string,
    missionId: string,
    requested?: string
  ) => {
    agent_id: string;
    business_id: string;
    project_id: string;
    sourceLists?: readonly (readonly string[])[];
  } | null;
  knowledge: (ownerId: string, businessId: string, projectId: string) => readonly AgentKnowledge[];
  revokedSources?: (ownerId: string, projectId: string) => readonly string[];
  maxBytes?: number;
}): void {
  const typed = options.app.withTypeProvider<TypeBoxTypeProvider>();
  const params = Type.Object({
    id: Type.String({ minLength: 1, maxLength: 160 })
  });
  const query = Type.Object({
    step: Type.String({ minLength: 1, maxLength: 120 }),
    agent_id: Type.Optional(Type.String({ minLength: 1, maxLength: 160 }))
  });
  typed.get(
    "/api/v1/stars/missions/:id/agent-context",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, querystring: query }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = options.identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send({ error: "STARS_OWNER_CONTROL_REQUIRED" });
      const mission = options.resolveMission(
        identity.owner_id,
        request.params.id,
        request.query.agent_id
      );
      if (
        !mission ||
        (request.query.agent_id !== undefined && request.query.agent_id !== mission.agent_id)
      )
        return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      const req: AgentContextRequest = {
        agent_id: mission.agent_id,
        owner_id: identity.owner_id,
        business_id: mission.business_id,
        project_id: mission.project_id,
        step: request.query.step,
        query: request.query.step,
        max_bytes: options.maxBytes ?? 32_000,
        allowed_scopes: ["team", "business", "project"]
      };
      try {
        const revoked = new Set(options.revokedSources?.(identity.owner_id, mission.project_id));
        const knowledge = options
          .knowledge(identity.owner_id, mission.business_id, mission.project_id)
          .filter(
            (item) =>
              !mission.sourceLists ||
              mission.sourceLists.every(
                (ids) => !!item.origin.source_id && ids.includes(item.origin.source_id)
              )
          )
          .map((item) =>
            item.origin.source_id && revoked.has(item.origin.source_id)
              ? { ...item, revoked: true }
              : item
          );
        return buildAgentContext(knowledge, req);
      } catch (error) {
        if (error instanceof AgentContextError) return reply.code(400).send({ error: error.code });
        throw error;
      }
    }
  );
}
