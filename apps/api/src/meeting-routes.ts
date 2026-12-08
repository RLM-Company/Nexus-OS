import { createHash } from "node:crypto";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import {
  MeetingError,
  applyMeetingEvent,
  createMeeting,
  meetingMinutes,
  createDeliberation,
  addClaim,
  addObjection,
  decide,
  conclude,
  followUpTasks,
  DeliberationError,
  type DeliberationClaimKind,
  type Deliberation,
  type MeetingCapability,
  type MeetingPurpose,
  type MeetingEvent
} from "@cosmora/core";
import {
  MeetingStoreConflict,
  type MeetingStore,
  type StarsMissionStore,
  type StoredMeeting
} from "@cosmora/db";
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
  stars,
  identityFor,
  ownerActive = () => true
}: {
  app: FastifyInstance;
  store: MeetingStore;
  media?: Pick<MediaService, "get"> | undefined;
  stars?: Pick<StarsMissionStore, "get" | "save">;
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

  // Stars conference deliberation: a structured, persisted discussion with a
  // fixed moderator, recorded objections and idempotent follow-up keys.
  const deliberationOf = (meeting: StoredMeeting): Deliberation | null =>
    (meeting as StoredMeeting & { deliberation?: Deliberation }).deliberation ?? null;
  const saveDeliberation = (
    meeting: StoredMeeting,
    owner: string,
    next: Deliberation
  ): StoredMeeting =>
    store.save(
      { ...meeting, deliberation: next } as StoredMeeting & { deliberation: Deliberation },
      owner,
      meeting.version
    );
  const deliberationError = (
    reply: {
      code(status: number): { send(value: unknown): unknown };
    },
    cause: unknown
  ) => {
    if (cause instanceof DeliberationError)
      return reply
        .code(
          cause.code === "NOT_MODERATOR" || cause.code === "UNKNOWN_PARTICIPANT"
            ? 403
            : cause.code === "CLOSED"
              ? 409
              : cause.code === "DUPLICATE"
                ? 409
                : 400
        )
        .send({ error: { code: cause.code } });
    return replyError(reply, cause);
  };
  const deliberationBody = Type.Object(
    {
      expected_version: Type.Integer({ minimum: 1 }),
      action: Type.Union([
        Type.Literal("create"),
        Type.Literal("claim"),
        Type.Literal("object"),
        Type.Literal("decide"),
        Type.Literal("conclude")
      ]),
      topic: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
      moderator_id: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
      participant_id: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
      kind: Type.Optional(
        Type.Union([
          Type.Literal("fact"),
          Type.Literal("hypothesis"),
          Type.Literal("argument_for"),
          Type.Literal("argument_against")
        ])
      ),
      target_claim_id: Type.Optional(Type.String({ maxLength: 120 })),
      weak_point: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
      proposal: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
      text: Type.Optional(Type.String({ minLength: 1, maxLength: 4000 })),
      basis: Type.Optional(Type.String({ minLength: 1, maxLength: 2000 })),
      changed_from: Type.Optional(Type.String({ maxLength: 120 })),
      at: Type.Optional(Type.String({ format: "date-time" }))
    },
    { additionalProperties: false }
  );

  app.post<{
    Params: { id: string };
    Body: { expected_version: number; action: string };
  }>(
    base + "/:id/deliberation",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: deliberationBody }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send({ error: "OWNER_REQUIRED" });
      const owner = identity.owner_id;
      const current = store.get(request.params.id, owner);
      if (!current) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      if (request.body.expected_version !== current.version)
        return reply.code(409).send({ error: "STALE_MEETING_VERSION" });
      const body = request.body as unknown as Parameters<typeof createDeliberation>[0] & {
        action: string;
        participant_id?: string;
        kind?: DeliberationClaimKind;
        target_claim_id?: string;
        weak_point?: string;
        proposal?: string;
        text?: string;
        basis?: string;
        changed_from?: string | null;
        at?: string;
      };
      const at = body.at ?? new Date().toISOString();
      try {
        const existing = deliberationOf(current);
        if (body.action === "create") {
          if (existing) return reply.code(409).send({ error: "DELIBERATION_EXISTS" });
          const moderatorId = body.moderator_id;
          const moderator = current.participants.find((p) => p.id === moderatorId);
          if (!moderator || moderator.role !== "host")
            return reply.code(403).send({ error: "MODERATOR_REQUIRED" });
          const next = createDeliberation({
            meeting_id: current.id,
            topic: body.topic,
            moderator_id: moderatorId,
            participants: current.participants.map((p) => ({
              id: p.id,
              role: p.role === "host" ? "moderator" : "agent",
              ...(p.role === "agent" ? { agent_id: p.id } : {})
            }))
          });
          return reply.code(201).send(deliberationOf(saveDeliberation(current, owner, next)));
        }
        if (!existing) return reply.code(404).send({ error: "DELIBERATION_NOT_FOUND" });
        let next: Deliberation;
        if (body.action === "claim") {
          next = addClaim(existing, {
            participant_id: body.participant_id!,
            kind: body.kind!,
            text: body.text!,
            at
          });
        } else if (body.action === "object") {
          next = addObjection(existing, {
            participant_id: body.participant_id!,
            target_claim_id: body.target_claim_id!,
            weak_point: body.weak_point!,
            proposal: body.proposal!,
            at
          });
        } else if (body.action === "decide") {
          next = decide(existing, {
            moderator_id: body.moderator_id,
            text: body.text!,
            basis: body.basis!,
            ...(body.changed_from ? { changed_from: body.changed_from } : {}),
            at
          });
        } else {
          next = conclude(existing, body.moderator_id);
        }
        return deliberationOf(saveDeliberation(current, owner, next));
      } catch (cause) {
        return deliberationError(reply, cause);
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    base + "/:id/deliberation",
    { schema: { params } },
    (request, reply) => {
      const meeting = store.get(request.params.id, identityFor(request).owner_id);
      if (!meeting) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      return deliberationOf(meeting) ?? reply.code(404).send({ error: "DELIBERATION_NOT_FOUND" });
    }
  );

  app.post<{
    Params: { id: string };
    Body: {
      expected_version: number;
      decision_id: string;
      target_agent: string;
      task: string;
      mission_id?: string;
      node_id?: string;
    };
  }>(
    base + "/:id/deliberation/follow-up",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            ...versioned,
            decision_id: Type.String({ minLength: 1, maxLength: 120 }),
            target_agent: Type.String({ minLength: 1, maxLength: 120 }),
            task: Type.String({ minLength: 1, maxLength: 4000 }),
            mission_id: Type.Optional(Type.String({ maxLength: 160 })),
            node_id: Type.Optional(Type.String({ maxLength: 160 }))
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send({ error: "OWNER_REQUIRED" });
      const owner = identity.owner_id;
      const current = store.get(request.params.id, owner);
      if (!current) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      if (request.body.expected_version !== current.version)
        return reply.code(409).send({ error: "STALE_MEETING_VERSION" });
      const deliberation = deliberationOf(current);
      if (!deliberation) return reply.code(404).send({ error: "DELIBERATION_NOT_FOUND" });
      const body = request.body;
      try {
        const followUp = followUpTasks(deliberation, {
          decision_id: body.decision_id,
          target_agent: body.target_agent,
          task: body.task,
          ...(body.mission_id ? { mission_id: body.mission_id } : {}),
          ...(body.node_id ? { node_id: body.node_id } : {}),
          created_at: new Date().toISOString()
        })[0]!;
        if (deliberation.followUps?.some((f) => f.idempotency_key === followUp.idempotency_key))
          return reply.code(200).send(followUp);
        const next: Deliberation = {
          ...deliberation,
          followUps: [...(deliberation.followUps ?? []), followUp]
        };
        return reply
          .code(201)
          .send(deliberationOf(saveDeliberation(current, owner, next))!.followUps!.at(-1));
      } catch (cause) {
        return deliberationError(reply, cause);
      }
    }
  );

  app.post<{
    Params: { id: string };
    Body: { idempotency_key: string; mission_id: string; node_id: string };
  }>(
    base + "/:id/deliberation/dispatch",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            idempotency_key: Type.String({ minLength: 1, maxLength: 300 }),
            mission_id: Type.String({ minLength: 1, maxLength: 160 }),
            node_id: Type.String({ minLength: 1, maxLength: 160 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      if (!stars) return reply.code(503).send({ error: "STARS_DISPATCH_NOT_CONFIGURED" });
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send({ error: "OWNER_REQUIRED" });
      const owner = identity.owner_id;
      const meeting = store.get(request.params.id, owner);
      if (!meeting) return reply.code(404).send({ error: "MEETING_NOT_FOUND" });
      const deliberation = deliberationOf(meeting);
      const followUp = deliberation?.followUps?.find(
        (entry) => entry.idempotency_key === request.body.idempotency_key
      );
      if (!followUp || !deliberation) return reply.code(404).send({ error: "FOLLOW_UP_NOT_FOUND" });
      if (
        request.body.mission_id !== followUp.mission_id ||
        request.body.node_id !== followUp.node_id
      )
        return reply.code(409).send({ error: "FOLLOW_UP_TARGET_MISMATCH" });
      const mission = stars.get(followUp.mission_id, owner);
      if (!mission) return reply.code(404).send({ error: "STARS_MISSION_NOT_FOUND" });
      // UUID-shaped message id derived from the follow-up key, so replay is
      // recognized by the existing node-message idempotency check.
      const digest = createHash("sha256").update(followUp.idempotency_key).digest("hex");
      const messageId = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`;
      const messages = (mission.node_messages ?? []) as Array<Record<string, unknown>>;
      const existing = messages.find((message) => message.id === messageId);
      if (existing) return reply.code(200).send(existing);
      const message = {
        id: messageId,
        node_id: followUp.node_id,
        graph_version: 1,
        author_id: owner,
        text: `[Решение совещания ${deliberation.meeting_id}:${followUp.decision_id}] ${followUp.task}`,
        created_at: new Date().toISOString()
      };
      try {
        stars.save(
          { ...mission, version: mission.version + 1, node_messages: [...messages, message] },
          owner,
          mission.version
        );
        return reply.code(201).send(message);
      } catch (cause) {
        return replyError(reply, cause);
      }
    }
  );
}
