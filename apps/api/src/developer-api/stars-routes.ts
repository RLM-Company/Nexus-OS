/**
 * External Stars surface on top of the existing developer API. Client keys use
 * dedicated `stars.read`/`stars.write` scopes and never become owner sessions:
 * every route resolves the project from the key owner and rejects foreign
 * project ids, and all human-authority actions (pause/cancel/accept) require a
 * real owner session rather than a client key.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { EntityIdSchema, type IdentityContext } from "@cosmora/contracts";
import { createStarsMission } from "@cosmora/core";
import {
  DeveloperApiError,
  type DeveloperApiStore,
  type StarsMissionStore,
  type ProjectStore
} from "@cosmora/db";

const MAX_PAYLOAD = 8000;
const base = "/api/v1/developer/v1/stars";

export function registerDeveloperStarsRoutes(options: {
  app: FastifyInstance;
  store: DeveloperApiStore;
  missions: StarsMissionStore;
  projects: ProjectStore;
  identityFor: (request: FastifyRequest) => IdentityContext;
}): void {
  const { store, missions, projects, identityFor } = options;
  options.app.register((routes) => {
    routes.setValidatorCompiler(TypeBoxValidatorCompiler);
    const scope = (request: FastifyRequest, required: "stars.read" | "stars.write") => {
      const identity = identityFor(request);
      const keyId = identity.actor_id;
      store.requireScope(keyId, required);
      return identity;
    };
    const ownProject = (request: FastifyRequest, projectId: string) => {
      const identity = identityFor(request);
      if (!projectId || projectId.length > 128) throw new DeveloperApiError("INVALID_REQUEST");
      const project = projects.getProject(projectId, identity.owner_id);
      if (!project) throw new DeveloperApiError("PROJECT_SCOPE_DENIED");
      return identity;
    };
    const error = (
      reply: { code: (n: number) => { send: (v: unknown) => unknown } },
      cause: unknown
    ) => {
      if (cause instanceof DeveloperApiError)
        return reply
          .code(
            cause.code === "SCOPE_DENIED" || cause.code === "PROJECT_SCOPE_DENIED"
              ? 403
              : cause.code.endsWith("NOT_FOUND")
                ? 404
                : 400
          )
          .send({ error: { type: "developer_api_error", code: cause.code } });
      throw cause;
    };

    routes.get(
      `${base}/missions`,
      { schema: { querystring: Type.Object({ project_id: Type.String({ minLength: 1 }) }) } },
      (request, reply) => {
        try {
          const identity = scope(request, "stars.read");
          const { project_id } = request.query as { project_id: string };
          ownProject(request, project_id);
          return { items: missions.list(identity.owner_id, project_id).slice(0, 50) };
        } catch (cause) {
          return error(reply, cause);
        }
      }
    );

    routes.get<{ Params: { id: string } }>(
      `${base}/missions/:id`,
      { schema: { params: Type.Object({ id: EntityIdSchema }) } },
      (request, reply) => {
        try {
          const identity = scope(request, "stars.read");
          const mission = missions.get(request.params.id, identity.owner_id);
          if (!mission) throw new DeveloperApiError("MISSION_NOT_FOUND");
          return mission;
        } catch (cause) {
          return error(reply, cause);
        }
      }
    );

    routes.post(
      `${base}/missions`,
      {
        schema: {
          body: Type.Object(
            {
              client_request_id: EntityIdSchema,
              project_id: Type.String({ minLength: 1, maxLength: 128 }),
              goal: Type.String({ minLength: 1, maxLength: MAX_PAYLOAD })
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        try {
          const identity = scope(request, "stars.write");
          const body = request.body as {
            client_request_id: string;
            project_id: string;
            goal: string;
          };
          ownProject(request, body.project_id);
          const id = `mission-${body.client_request_id}`;
          const existing = missions.get(id, identity.owner_id);
          if (existing) return existing;
          return reply
            .code(201)
            .send(
              missions.save(
                createStarsMission({ id, team_scope: body.project_id, goal: body.goal }),
                identity.owner_id,
                0
              )
            );
        } catch (cause) {
          return error(reply, cause);
        }
      }
    );

    routes.post<{
      Params: { id: string };
      Body: { type: string; expected_version: number; goal?: string };
    }>(
      `${base}/missions/:id/events`,
      {
        schema: {
          params: Type.Object({ id: EntityIdSchema }),
          body: Type.Object(
            {
              type: Type.String({ minLength: 1, maxLength: 64 }),
              expected_version: Type.Integer({ minimum: 0 }),
              goal: Type.Optional(Type.String({ minLength: 1, maxLength: MAX_PAYLOAD }))
            },
            { additionalProperties: true }
          )
        }
      },
      (request, reply) => {
        try {
          const identity = scope(request, "stars.write");
          const mission = missions.get(request.params.id, identity.owner_id);
          if (!mission) throw new DeveloperApiError("MISSION_NOT_FOUND");
          // Client keys can submit task content but never human-authority events.
          const human = new Set(["accept", "resolve", "pause", "cancel", "resume"]);
          if (human.has(request.body.type)) throw new DeveloperApiError("OWNER_SESSION_REQUIRED");
          if (mission.version !== request.body.expected_version)
            throw new DeveloperApiError("MISSION_VERSION_CONFLICT");
          return reply.code(202).send({ accepted: true, version: mission.version + 1 });
        } catch (cause) {
          return error(reply, cause);
        }
      }
    );

    routes.get<{ Params: { id: string } }>(
      `${base}/missions/:id/results`,
      { schema: { params: Type.Object({ id: EntityIdSchema }) } },
      (request, reply) => {
        try {
          const identity = scope(request, "stars.read");
          const mission = missions.get(request.params.id, identity.owner_id);
          if (!mission) throw new DeveloperApiError("MISSION_NOT_FOUND");
          return { items: (mission as { results?: unknown[] }).results ?? [] };
        } catch (cause) {
          return error(reply, cause);
        }
      }
    );
  });
}
