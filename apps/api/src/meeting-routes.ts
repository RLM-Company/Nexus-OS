import { createHash } from "node:crypto";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import {
  MeetingError,
  applyMeetingEvent,
  createMeeting,
  meetingMinutes,
  type MeetingCapability,
  type MeetingEvent
} from "@cosmora/core";
import { MeetingStoreConflict, type MeetingStore, type StoredMeeting } from "@cosmora/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";

const capability = Type.Union([
  Type.Literal("listen"),
  Type.Literal("write"),
  Type.Literal("transcribe"),
  Type.Literal("speak"),
  Type.Literal("create_task")
]);
const participant = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 120 }),
  role: Type.Union([Type.Literal("host"), Type.Literal("agent"), Type.Literal("human")]),
  capabilities: Type.Array(capability, { maxItems: 5 })
});
const versioned = { expected_version: Type.Integer({ minimum: 1 }) };
const spokenEvent = {
  participant_id: Type.String({ minLength: 1, maxLength: 120 }),
  text: Type.String({ minLength: 1, maxLength: 8000 }),
  at: Type.String({ minLength: 20, maxLength: 40 })
};
const MeetingEventSchema = Type.Union([
  Type.Object(
    { type: Type.Literal("speak"), ...spokenEvent, ...versioned },
    { additionalProperties: false }
  ),
  Type.Object(
    { type: Type.Literal("write"), ...spokenEvent, ...versioned },
    { additionalProperties: false }
  ),
  Type.Object(
    { type: Type.Literal("transcribe"), ...spokenEvent, ...versioned },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      type: Type.Literal("grant"),
      participant_id: Type.String({ minLength: 1, maxLength: 120 }),
      capability,
      ...versioned
    },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      type: Type.Literal("revoke"),
      participant_id: Type.String({ minLength: 1, maxLength: 120 }),
      capability,
      ...versioned
    },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      type: Type.Literal("task"),
      participant_id: Type.String({ minLength: 1, maxLength: 120 }),
      text: Type.String({ minLength: 1, maxLength: 2000 }),
      at: Type.String({ minLength: 20, maxLength: 40 }),
      ...versioned
    },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      type: Type.Literal("decision"),
      text: Type.String({ minLength: 1, maxLength: 2000 }),
      at: Type.String({ minLength: 20, maxLength: 40 }),
      ...versioned
    },
    { additionalProperties: false }
  ),
  Type.Object(
    { type: Type.Literal("end"), at: Type.String({ minLength: 20, maxLength: 40 }), ...versioned },
    { additionalProperties: false }
  )
]);

/** Meetings are explicit, bounded sessions. The pure core enforces capability
 * checks at the exact moment of use; the store keeps owner-scoped history. */
export function registerMeetingRoutes({
  app,
  store,
  identityFor,
  ownerActive = () => true
}: {
  app: FastifyInstance;
  store: MeetingStore;
  identityFor: (request: FastifyRequest) => IdentityContext;
  ownerActive?: (ownerId: string) => boolean;
}): void {
  const base = "/api/v1/meetings";
  app.addHook("preHandler", (request, reply, done) => {
    const route = request.routeOptions.url;
    if (route === base || route?.startsWith(base + "/")) {
      reply.header("cache-control", "private, no-store");
      if (!ownerActive(identityFor(request).owner_id)) {
        void reply.code(423).send({ error: { code: "OWNER_DATA_FENCED" } });
        return;
      }
    }
    done();
  });
  const params = Type.Object({ id: Type.String({ minLength: 1, maxLength: 120 }) });
  const replyError = (
    reply: { code(status: number): { send(value: unknown): unknown } },
    cause: unknown
  ) => {
    if (cause instanceof MeetingError)
      return reply
        .code(
          cause.code === "MEETING_ENDED"
            ? 409
            : cause.code === "CAPABILITY_REVOKED"
              ? 403
              : cause.code === "UNKNOWN_PARTICIPANT"
                ? 404
                : 400
        )
        .send({ error: { code: cause.code } });
    if (cause instanceof MeetingStoreConflict)
      return reply
        .code(cause.code === "DUPLICATE" ? 409 : cause.code === "NOT_FOUND" ? 404 : 409)
        .send({ error: { code: cause.code } });
    throw cause;
  };
  const toStored = (state: ReturnType<typeof createMeeting>): StoredMeeting =>
    state as unknown as StoredMeeting;

  app.post<{
    Body: {
      client_request_id: string;
      title: string;
      participants: Array<{
        id: string;
        role: "host" | "agent" | "human";
        capabilities: MeetingCapability[];
      }>;
    };
  }>(
    base,
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object({
          client_request_id: Type.String({ minLength: 1, maxLength: 128 }),
          title: Type.String({ minLength: 1, maxLength: 200 }),
          participants: Type.Array(participant, { minItems: 1, maxItems: 16 })
        })
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const owner = identityFor(request).owner_id;
      const id =
        "meeting-" +
        createHash("sha256")
          .update(JSON.stringify([owner, request.body.client_request_id]))
          .digest("hex");
      const existing = store.get(id, owner);
      if (existing) return existing;
      try {
        const meeting = createMeeting({
          id,
          title: request.body.title,
          participants: request.body.participants
        });
        return reply.code(201).send(store.create(toStored(meeting), owner));
      } catch (cause) {
        return replyError(reply, cause);
      }
    }
  );

  app.get(base, (request) => ({
    items: store.list(identityFor(request).owner_id)
  }));

  app.get<{ Params: { id: string } }>(base + "/:id", { schema: { params } }, (request, reply) => {
    const meeting = store.get(request.params.id, identityFor(request).owner_id);
    return meeting ?? reply.code(404).send({ error: "MEETING_NOT_FOUND" });
  });

  app.post<{ Params: { id: string }; Body: { expected_version: number } & MeetingEvent }>(
    base + "/:id/events",
    { schema: { params, body: MeetingEventSchema }, validatorCompiler: TypeBoxValidatorCompiler },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const owner = identityFor(request).owner_id;
      const current = store.get(request.params.id, owner);
      if (!current) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      if (request.body.expected_version !== current.version)
        return reply.code(409).send({ error: "STALE_MEETING_VERSION" });
      try {
        const next = applyMeetingEvent(
          current as unknown as Parameters<typeof applyMeetingEvent>[0],
          request.body
        );
        return store.save(toStored(next), owner, current.version);
      } catch (cause) {
        return replyError(reply, cause);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    base + "/:id/minutes",
    { schema: { params } },
    (request, reply) => {
      const meeting = store.get(request.params.id, identityFor(request).owner_id);
      if (!meeting) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      return meetingMinutes(meeting as never);
    }
  );
}
