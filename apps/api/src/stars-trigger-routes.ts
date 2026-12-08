/**
 * #06 Stars trigger management leaf.
 *
 * One trigger per call. Repeated calls with the same body reuse the stable
 * occurrence key inside dispatchStarsTrigger: no duplicate wake, no new mission.
 * The owner is always taken from the authenticated identity; no owner id or
 * permission is inferred from a trigger payload.
 *
 * External actions are never invoked; this only wakes an existing mission with
 * an idempotent message. Permission checks stay with #1/#3 and policy-engine.
 */
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { Type } from "typebox";
import type { StarsMissionStore } from "@cosmora/db";
import { dispatchStarsTrigger, type StarsTriggerDispatchResult } from "./stars-trigger-dispatch.js";
import type { StarsTriggerSpec } from "./stars-trigger-evaluator.js";

const body = Type.Object(
  {
    source_id: Type.String({ minLength: 1, maxLength: 240 }),
    kind: Type.Union([Type.Literal("event"), Type.Literal("schedule"), Type.Literal("condition")]),
    project_id: Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()]),
    mission_id: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })),
    at: Type.String({ minLength: 24, maxLength: 24 }),
    condition: Type.Optional(
      Type.Union([
        Type.Literal("all_verified"),
        Type.Literal("pending_result"),
        Type.Literal("awaiting_owner")
      ])
    ),
    wait_for: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 240 }), { maxItems: 32 })
    )
  },
  { additionalProperties: false }
);

export function registerStarsTriggerRoutes(options: {
  app: FastifyInstance;
  missions: StarsMissionStore;
  identityFor: (request: FastifyRequest) => IdentityContext;
  now?: () => string;
}): void {
  const { app, missions: missionsStore, identityFor } = options;
  const now = options.now ?? (() => new Date().toISOString());

  /** Firing history from the authoritative mission journal, never a fake log. */
  app.get<{ Querystring: { missionId?: string } }>(
    "/api/v1/stars/triggers/history",
    {
      schema: {
        querystring: Type.Object(
          { missionId: Type.Optional(Type.String({ minLength: 1, maxLength: 240 })) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const identity = identityFor(request);
      const saved = request.query.missionId
        ? [missionsStore.get(request.query.missionId, identity.owner_id)].filter(Boolean)
        : missionsStore.list(identity.owner_id);
      const items = saved.flatMap((mission) => {
        const value = mission as unknown as {
          id: string;
          messages: Array<{ id: string; text: string; at: number }>;
        };
        return (value.messages ?? [])
          .filter((message) => message.text.startsWith("[trigger:"))
          .map((message) => ({
            mission_id: value.id,
            message_id: message.id,
            source_id: message.text,
            at: new Date(message.at).toISOString()
          }));
      });
      return reply.send({ items });
    }
  );

  app.post<{ Body: StarsTriggerSpec }>(
    "/api/v1/stars/triggers/evaluate",
    { schema: { body } },
    (request, reply) => {
      const identity = identityFor(request);
      const result: StarsTriggerDispatchResult = dispatchStarsTrigger(
        missionsStore,
        identity.owner_id,
        request.body,
        now()
      );
      return reply.send(result);
    }
  );
}
