import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import { MeetingError, applyMeetingEvent, createMeeting, meetingMinutes } from "@cosmora/core";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";

/** Local copy of MeetingCapability from @cosmora/core, to avoid ESLint
 * no-unsafe-* errors on cross-workspace type resolution. */
type MeetingCapability = "listen" | "write" | "transcribe" | "speak" | "create_task";

type MeetingParticipant = {
  id: string;
  role: "host" | "agent" | "human";
  capabilities: MeetingCapability[];
};

type MeetingTurn = {
  participant_id: string;
  capability: MeetingCapability;
  text: string;
  at: string;
};

type MeetingTask = {
  from: string;
  text: string;
  at: string;
};

type MeetingMinutesEntry = {
  at: string;
  kind: "decision" | "task" | "note";
  text: string;
};

type Meeting = {
  id: string;
  title: string;
  participants: MeetingParticipant[];
  transcript: MeetingTurn[];
  tasks: MeetingTask[];
  minutes: MeetingMinutesEntry[];
  status: "active" | "ended";
  version: number;
};

/** Local shape of a stored meeting row, matching @cosmora/db StoredMeeting. */
type StoredMeeting = {
  id: string;
  title: string;
  status: string;
  participants: Array<{
    id: string;
    role: string;
    capabilities: string[];
  }>;
  transcript: Array<{ participant_id: string; capability: string; text: string; at: string }>;
  tasks: Array<{ from: string; text: string; at: string }>;
  minutes: Array<{ at: string; kind: string; text: string }>;
  version: number;
};

/** Local shape of the meeting store, matching @cosmora/db MeetingStore. */
type MeetingStore = {
  get(meetingId: string, ownerId: string): StoredMeeting | null;
  list(ownerId: string): StoredMeeting[];
  create(meeting: StoredMeeting, ownerId: string): StoredMeeting;
  save(next: StoredMeeting, ownerId: string, expectedVersion: number): StoredMeeting;
};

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

/** Converts a stored meeting row into the pure core Meeting type. */
function storedToMeeting(stored: StoredMeeting): Meeting {
  return {
    id: stored.id,
    title: stored.title,
    status: stored.status as Meeting["status"],
    participants: stored.participants.map((p) => ({
      id: p.id,
      role: p.role as MeetingParticipant["role"],
      capabilities: p.capabilities as MeetingCapability[]
    })),
    transcript: stored.transcript.map((t) => ({
      participant_id: t.participant_id,
      capability: t.capability as MeetingCapability,
      text: t.text,
      at: t.at
    })),
    tasks: stored.tasks,
    minutes: stored.minutes as MeetingMinutesEntry[],
    version: stored.version
  };
}

/** Converts a pure core Meeting into the stored row type. */
function meetingToStored(meeting: Meeting): StoredMeeting {
  return {
    id: meeting.id,
    title: meeting.title,
    status: meeting.status,
    participants: meeting.participants.map((p) => ({
      id: p.id,
      role: p.role,
      capabilities: p.capabilities
    })),
    transcript: meeting.transcript.map((t) => ({
      participant_id: t.participant_id,
      capability: t.capability,
      text: t.text,
      at: t.at
    })),
    tasks: meeting.tasks,
    minutes: meeting.minutes,
    version: meeting.version
  };
}

/** Meetings are explicit, bounded sessions. The pure core enforces capability
 * checks at the exact moment of use; the store keeps owner-scoped history. */
export function registerMeetingRoutes({
  app,
  store,
  identityFor
}: {
  app: FastifyInstance;
  store: MeetingStore;
  identityFor: (request: FastifyRequest) => IdentityContext;
}): void {
  app.setValidatorCompiler(TypeBoxValidatorCompiler);
  const base = "/api/v1/meetings";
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
    throw cause;
  };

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
      const id = "meeting-" + request.body.client_request_id;
      const existing = store.get(id, owner);
      if (existing) return existing;
      try {
        const meeting = createMeeting({
          id,
          title: request.body.title,
          participants: request.body.participants
        });
        return reply.code(201).send(store.create(meetingToStored(meeting), owner));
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

  app.post<{
    Params: { id: string };
    Body: { expected_version: number } & Type.Static<typeof MeetingEventSchema>;
  }>(base + "/:id/events", { schema: { params, body: MeetingEventSchema } }, (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const owner = identityFor(request).owner_id;
    const current = store.get(request.params.id, owner);
    if (!current) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
    if (request.body.expected_version !== current.version)
      return reply.code(409).send({ error: "STALE_MEETING_VERSION" });
    try {
      const currentMeeting = storedToMeeting(current);
      const next = applyMeetingEvent(currentMeeting, request.body);
      return store.save(meetingToStored(next), owner, current.version);
    } catch (cause) {
      return replyError(reply, cause);
    }
  });

  app.get<{ Params: { id: string } }>(
    base + "/:id/minutes",
    { schema: { params } },
    (request, reply) => {
      const meeting = store.get(request.params.id, identityFor(request).owner_id);
      if (!meeting) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      return meetingMinutes(storedToMeeting(meeting));
    }
  );
}
