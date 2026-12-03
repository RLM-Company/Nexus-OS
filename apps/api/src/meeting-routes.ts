import { createHash } from "node:crypto";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import {
  MeetingError,
  applyMeetingEvent,
  createMeeting,
  meetingMinutes,
  type MeetingCapability,
  type MeetingPurpose,
  type MeetingEvent
} from "@cosmora/core";
import { MeetingStoreConflict, type MeetingStore, type StoredMeeting } from "@cosmora/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { MediaService } from "./media/media-service.js";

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
      type: Type.Union([Type.Literal("decision"), Type.Literal("question")]),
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
  media,
  identityFor,
  ownerActive = () => true
}: {
  app: FastifyInstance;
  store: MeetingStore;
  media?: Pick<MediaService, "get"> | undefined;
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
      purpose?: MeetingPurpose;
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
          purpose: Type.Optional(
            Type.Union([
              Type.Literal("transcription"),
              Type.Literal("minutes"),
              Type.Literal("follow_up")
            ])
          ),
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
          ...(request.body.purpose === undefined ? {} : { purpose: request.body.purpose }),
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

  app.post<{
    Params: { id: string };
    Body: { expected_version: number; job_id: string; confirmed: true };
  }>(
    base + "/:id/transcriptions",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            ...versioned,
            job_id: Type.String({ pattern: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$" }),
            confirmed: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send({ error: "OWNER_REQUIRED" });
      const current = store.get(request.params.id, identity.owner_id);
      if (!current) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      if (current.status !== "active") return reply.code(409).send({ error: "MEETING_ENDED" });
      const agent = current.participants.find(({ id, role }) => id === "agent" && role === "agent");
      if (!agent?.capabilities.includes("transcribe"))
        return reply.code(403).send({ error: "CAPABILITY_REVOKED" });
      const { job_id, expected_version } = request.body;
      if (current.transcript.some((turn) => turn.recording?.job_id === job_id)) return current;
      if (expected_version !== current.version)
        return reply.code(409).send({ error: "STALE_MEETING_VERSION" });

      const job = media?.get(job_id, identity.owner_id);
      if (!job) return reply.code(404).send({ error: "TRANSCRIPTION_NOT_FOUND" });
      const sha256 = job.parameters?.audio_sha256;
      if (
        job.kind !== "transcription" ||
        job.status !== "done" ||
        typeof job.transcript !== "string" ||
        !job.transcript.trim() ||
        job.transcript.length > 8000 ||
        !Number.isFinite(Date.parse(job.created_at)) ||
        typeof sha256 !== "string" ||
        !/^[a-f0-9]{64}$/u.test(sha256)
      )
        return reply.code(422).send({ error: "TRANSCRIPTION_NOT_AVAILABLE" });
      const next = applyMeetingEvent(
        current as unknown as Parameters<typeof applyMeetingEvent>[0],
        {
          type: "transcribe",
          participant_id: agent.id,
          text: job.transcript,
          at: job.created_at
        }
      );
      const turn = next.transcript.at(-1)!;
      turn.recording = { job_id, sha256 };
      try {
        return store.save(toStored(next), identity.owner_id, expected_version);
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
