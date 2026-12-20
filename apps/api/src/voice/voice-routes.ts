import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import type { MediaService } from "../media/media-service.js";
import { Type } from "typebox";
import { VoiceError, VoiceSessions, type VoiceInput } from "./voice-session.js";

const path = "/api/v1/voice";
const params = Type.Object({ id: Type.String({ format: "uuid" }) });
type Params = { id: string };
type Dependencies = {
  media: MediaService | undefined;
  identityFor: (request: FastifyRequest) => IdentityContext;
  origin: string;
  epoch: (owner: string) => number | null;
  stopped: () => boolean;
};

export function registerVoiceRoutes(app: FastifyInstance, dependencies: Dependencies) {
  const sessions = new VoiceSessions(dependencies.media, dependencies.epoch, dependencies.stopped);
  const origin = new URL(dependencies.origin).origin;
  const respond = (reply: FastifyReply, action: () => unknown) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      return reply.send(action());
    } catch (error) {
      if (error instanceof VoiceError)
        return reply.code(error.status).send({ error: { code: error.code } });
      return reply.code(409).send({ error: { code: "VOICE_MEDIA_UNAVAILABLE" } });
    }
  };
  const mutation = (request: FastifyRequest, reply: FastifyReply, action: () => unknown) => {
    if (
      request.headers.origin !== origin ||
      request.headers["x-kosmora-voice-consent"] !== "explicit"
    )
      return reply.code(403).send({ error: { code: "VOICE_ORIGIN_OR_CONSENT_REQUIRED" } });
    return respond(reply, action);
  };
  app.get(path + "/capabilities", (_request, reply) => respond(reply, () => sessions.status()));
  app.post(path + "/sessions", (request, reply) =>
    mutation(request, reply, () => sessions.create(dependencies.identityFor(request)))
  );
  app.get<{ Params: Params }>(path + "/sessions/:id", { schema: { params } }, (request, reply) =>
    respond(reply, () => sessions.get(dependencies.identityFor(request), request.params.id))
  );
  app.post<{
    Params: Params;
    Body: { request_id: string; input: VoiceInput; explicit_paid_consent: boolean };
  }>(
    path + "/sessions/:id/turns",
    {
      bodyLimit: 2_004_096,
      schema: {
        params,
        body: Type.Object(
          {
            request_id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,64}$" }),
            explicit_paid_consent: Type.Boolean(),
            input: Type.Union([
              Type.Object(
                {
                  kind: Type.Literal("transcription"),
                  mime: Type.String({ maxLength: 64 }),
                  audio_base64: Type.String({
                    minLength: 4,
                    maxLength: 2_000_000,
                    pattern: "^[A-Za-z0-9+/]+={0,2}$"
                  }),
                  language: Type.Optional(Type.String({ minLength: 2, maxLength: 16 }))
                },
                { additionalProperties: false }
              ),
              Type.Object(
                {
                  kind: Type.Literal("speech"),
                  text: Type.String({ minLength: 1, maxLength: 4096 })
                },
                { additionalProperties: false }
              )
            ])
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      mutation(request, reply, () =>
        sessions.submit(
          dependencies.identityFor(request),
          request.params.id,
          request.body.request_id,
          request.body.input,
          request.body.explicit_paid_consent
        )
      )
  );
  app.post<{ Params: Params; Body: { job_id: string } }>(
    path + "/sessions/:id/handoff",
    { schema: { params, body: Type.Object({ job_id: Type.String({ format: "uuid" }) }) } },
    (request, reply) =>
      mutation(request, reply, () =>
        sessions.handoff(dependencies.identityFor(request), request.params.id, request.body.job_id)
      )
  );
  app.delete<{ Params: Params }>(path + "/sessions/:id", { schema: { params } }, (request, reply) =>
    mutation(request, reply, () =>
      sessions.close(dependencies.identityFor(request), request.params.id)
    )
  );
  app.addHook("onClose", (_app, done) => {
    sessions.stop();
    done();
  });
}
