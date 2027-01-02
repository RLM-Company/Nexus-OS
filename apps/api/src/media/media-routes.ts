import type { GeneralChatStore } from "@cosmora/db";
import type { GalleryEdit } from "./media-store.js";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { Type } from "typebox";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import {
  ChatImageAttachmentSchema,
  StudioStoryboardChangeSchema,
  type StudioStoryboardChange,
  type ChatImageAttachment
} from "@cosmora/contracts";
import { MediaCapabilityError, type MediaAudioMime } from "@cosmora/model-gateway";
import { VIDEO_ASSEMBLY_MAX_CLIPS } from "./video-assembly.js";
import type { MediaService } from "./media-service.js";
import { studioAssetHandoff } from "./image-studio-handoff.js";

const bad = (
  reply: { code: (value: number) => { send: (value: unknown) => unknown } },
  status: number,
  code: string,
  reason?: string
) => reply.code(status).send({ error: { code, ...(reason ? { reason } : {}) } });

const params = Type.Object({ id: Type.String({ format: "uuid" }) });
type Id = { id: string };
const unsupported = { ready: false, model: null, reason: "REGISTRY_UNAVAILABLE" } as const;

export const extractHeaderRequestId = (request: FastifyRequest): string | undefined => {
  const ids = [
    request.headers["x-client-request-id"],
    request.headers["idempotency-key"],
    (request.body as { client_request_id?: unknown } | null)?.client_request_id
  ].filter((value) => value !== undefined);
  if (ids.some((value) => typeof value !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)))
    throw new Error("INVALID_CLIENT_REQUEST_ID");
  if (new Set(ids).size > 1) throw new Error("REQUEST_ID_CONFLICT");
  return ids[0] as string | undefined;
};

export const mapMediaRouteError = (reply: FastifyReply, error: unknown, fallbackCode: string) => {
  if (error instanceof MediaCapabilityError) {
    return bad(reply, 400, error.code, error.reason);
  }
  const code = error instanceof Error ? error.message : fallbackCode;
  if (code === "MEDIA_SOURCE_NOT_FOUND" || code === "STORYBOARD_SCENE_NOT_FOUND")
    return bad(reply, 404, code);
  if (code === "CONSENT_REQUIRED") return bad(reply, 403, code);
  if (
    code === "MEDIA_BUSY" ||
    code === "IDEMPOTENCY_CONFLICT" ||
    code === "STORYBOARD_CONFLICT" ||
    code === "IMAGE_SOURCE_CHANGED"
  )
    return bad(reply, 409, code);
  if (
    code === "MEDIA_LIMIT" ||
    (error as { code?: unknown } | null)?.code === "USAGE_LIMIT_EXCEEDED"
  ) {
    return bad(reply, 429, "MEDIA_LIMIT");
  }
  if (
    code === "TEXT_REQUIRED" ||
    code === "IMAGE_REFERENCES_INVALID" ||
    code === "IMAGE_MASK_INVALID" ||
    code === "CREATIVE_OPTIONS_INVALID" ||
    code === "VIDEO_ASSEMBLY_LIMIT" ||
    code === "REQUEST_ID_CONFLICT" ||
    code === "INVALID_CLIENT_REQUEST_ID" ||
    code === "AUDIO_SIZE_INVALID" ||
    code === "AUDIO_FORMAT_INVALID" ||
    code === "AUDIO_DURATION_INVALID" ||
    code === "capability_unavailable"
  ) {
    return bad(reply, 400, code);
  }
  if (
    code === "MEDIA_UNAVAILABLE" ||
    code === "IMAGE_EDITING_UNAVAILABLE" ||
    code === "IMAGE_MASK_UNAVAILABLE"
  )
    return bad(reply, 503, code);
  return bad(reply, fallbackCode === "TRANSCRIPTION_FAILED" ? 400 : 503, fallbackCode);
};

/** Media is already bounded and verified by the store before serving a single byte range. */
function mediaRange(value: string, size: number) {
  const match = /^bytes=(\d{0,16})-(\d{0,16})$/.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const first = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const last = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first > last || first >= size)
    return null;
  return { first, last };
}

export function registerMediaRoutes(
  app: FastifyInstance,
  service: MediaService,
  identityFor: (request: FastifyRequest) => IdentityContext,
  chats?: Pick<GeneralChatStore, "getChat" | "getAssistantMessage" | "getRun">
): void {
  app.addHook("onSend", (request, reply, _payload, done) => {
    if (request.url.startsWith("/api/v1/media/"))
      reply.header("Cache-Control", "private, no-store");
    done();
  });
  // Non-simple owner-confirmation header prevents cross-origin form submission of paid work.
  app.addHook("preHandler", (request, reply, done) => {
    if (
      request.url.startsWith("/api/v1/media/") &&
      request.method === "POST" &&
      request.headers["x-kosmora-media-consent"] !== "explicit"
    ) {
      void bad(reply, 403, "EXPLICIT_HEADER_REQUIRED");
      return;
    }
    done();
  });

  app.get("/api/v1/media/image-studio/capabilities", () => service.imageStudioCapability());
  app.get<{ Params: Id }>(
    "/api/v1/media/image-studio/handoff/:id",
    { schema: { params } },
    (request, reply) => {
      try {
        return studioAssetHandoff(service, identityFor(request).owner_id, request.params.id)
          .descriptor;
      } catch (error) {
        return mapMediaRouteError(reply, error, "MEDIA_FAILURE");
      }
    }
  );

  app.get("/api/v1/media/capabilities", () => ({
    capabilities: {
      ...service.capabilities(),
      image_region_editing: service.imageMaskCapability(),
      video_assembly: service.videoAssemblyCapability(),
      video_generation: service.creativeCapability("video"),
      video_scene_regeneration: unsupported,
      sound_effects: service.creativeCapability("sfx"),
      music_generation: service.creativeCapability("music")
    },
    browser: {
      speech_recognition: "client-detected",
      speech_synthesis: "client-detected",
      mode: "browser_local_or_vendor_unverified",
      server_voice_assistant: false
    }
  }));

  const storyboardError = (reply: FastifyReply, error: unknown) => {
    const code = error instanceof Error ? error.message : "";
    if (code === "STORYBOARD_CONFLICT" || code === "IMAGE_SOURCE_CHANGED")
      return bad(reply, 409, code);
    if (code === "STORYBOARD_LIMIT") return bad(reply, 409, code);
    if (code === "STORYBOARD_SCENE_NOT_FOUND" || code === "MEDIA_SOURCE_NOT_FOUND")
      return bad(reply, 404, code);
    return bad(reply, 503, "STORYBOARD_UNAVAILABLE");
  };
  app.get<{ Querystring: { download?: string } }>(
    "/api/v1/media/storyboard",
    {
      schema: {
        querystring: Type.Object(
          { download: Type.Optional(Type.Literal("1")) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      try {
        const board = service.storyboard(identityFor(request).owner_id);
        if (request.query.download === "1")
          reply.header("Content-Disposition", 'attachment; filename="kosmora-storyboard.json"');
        reply.header("X-Content-Type-Options", "nosniff");
        return board;
      } catch (error) {
        return storyboardError(reply, error);
      }
    }
  );
  app.put<{ Body: StudioStoryboardChange }>(
    "/api/v1/media/storyboard",
    { validatorCompiler: TypeBoxValidatorCompiler, schema: { body: StudioStoryboardChangeSchema } },
    (request, reply) => {
      try {
        return service.storyboard(identityFor(request).owner_id, request.body);
      } catch (error) {
        return storyboardError(reply, error);
      }
    }
  );

  app.get("/api/v1/media/jobs", (request) => ({
    items: service.list(identityFor(request).owner_id)
  }));

  app.put<{ Params: Id; Body: GalleryEdit }>(
    "/api/v1/media/gallery/:id",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            title: Type.String({ maxLength: 120 }),
            favorite: Type.Boolean(),
            expected_version: Type.Integer({ minimum: 0, maximum: 2147483646 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const actor = identityFor(request);
      if (actor.actor_kind !== "owner" || actor.actor_id !== actor.owner_id)
        return bad(reply, 403, "OWNER_REQUIRED");
      try {
        return (
          service.editGallery(request.params.id, actor.owner_id, request.body) ??
          bad(reply, 404, "MEDIA_NOT_FOUND")
        );
      } catch (error) {
        if (error instanceof Error && error.message === "GALLERY_CONFLICT")
          return bad(reply, 409, "GALLERY_CONFLICT");
        return bad(reply, 503, "MEDIA_UNAVAILABLE");
      }
    }
  );

  // Both chat and Studio generation use this owner-scoped durable store.
  // Reading the gallery never dispatches work or requires an enabled provider.
  app.get("/api/v1/media/gallery", (request, reply) => {
    if (!service.storageReady()) return bad(reply, 503, "MEDIA_STORAGE_UNAVAILABLE");
    const identity = identityFor(request);
    const owner = identity.owner_id;
    function source(key: string | null | undefined, id: string) {
      if (
        !chats ||
        identity.actor_kind !== "owner" ||
        identity.actor_id !== owner ||
        !key?.startsWith("chat-image:")
      )
        return {};
      const runId = key.slice("chat-image:".length);
      const run = chats.getRun(runId, owner);
      if (run?.status !== "succeeded" || run.provider !== "media") return {};
      const chat = chats.getChat(run.chat_id, owner);
      if (!chat || chat.confidential) return {};
      const message = chats.getAssistantMessage(runId, owner);
      return message?.status === "completed" &&
        message.chat_id === chat.id &&
        message.content.includes("/api/v1/media/assets/" + id)
        ? { source_chat_id: chat.id }
        : {};
    }
    return {
      items: service
        .list(owner)
        .filter((job) => job.kind === "image" && job.status === "done" && job.asset)
        .map(
          ({
            id,
            kind,
            status,
            created_at,
            asset,
            gallery_title,
            gallery_favorite,
            gallery_version,
            client_request_id
          }) => ({
            ...source(client_request_id, id),
            gallery_title: gallery_title ?? "",
            gallery_favorite: gallery_favorite ?? false,
            gallery_version: gallery_version ?? 0,
            id,
            kind,
            status,
            error_code: null,
            created_at,
            asset: asset && {
              mime: asset.mime,
              extension: asset.extension,
              bytes: asset.bytes,
              ...(asset.width ? { width: asset.width } : {}),
              ...(asset.height ? { height: asset.height } : {})
            }
          })
        )
    };
  });

  app.post<{
    Body: {
      kind: "sfx" | "music";
      prompt: string;
      duration_seconds: number;
      instrumental?: boolean;
      explicit_paid_consent: boolean;
      client_request_id?: string;
    };
  }>(
    "/api/v1/media/creative-audio",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          {
            kind: Type.Union([Type.Literal("sfx"), Type.Literal("music")]),
            prompt: Type.String({ minLength: 1, maxLength: 1800 }),
            duration_seconds: Type.Integer({ minimum: 1, maximum: 60 }),
            instrumental: Type.Optional(Type.Boolean()),
            explicit_paid_consent: Type.Boolean(),
            client_request_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 }))
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const body = request.body;
      try {
        return reply
          .code(202)
          .send(
            service.enqueueCreativeAudio(
              identityFor(request).owner_id,
              body.kind,
              body.prompt,
              body.duration_seconds,
              body.instrumental ?? false,
              body.explicit_paid_consent,
              extractHeaderRequestId(request)
            )
          );
      } catch (error) {
        return mapMediaRouteError(reply, error, "MEDIA_FAILURE");
      }
    }
  );

  app.post<{
    Body: Parameters<MediaService["enqueueVideo"]>[1] & { client_request_id?: string };
  }>(
    "/api/v1/media/video",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          {
            prompt: Type.String({ minLength: 1, maxLength: 1800 }),
            duration_seconds: Type.Integer({ minimum: 3, maximum: 15 }),
            aspect_ratio: Type.Union([Type.Literal("16:9"), Type.Literal("9:16")]),
            explicit_paid_consent: Type.Boolean(),
            client_request_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
            scene: Type.Optional(
              Type.Object(
                {
                  id: Type.String({ format: "uuid" }),
                  version: Type.Integer({ minimum: 1, maximum: 12 })
                },
                { additionalProperties: false }
              )
            )
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      try {
        const job = service.enqueueVideo(
          identityFor(request).owner_id,
          request.body,
          extractHeaderRequestId(request)
        );
        return reply.code(202).send(job);
      } catch (error) {
        return mapMediaRouteError(reply, error, "MEDIA_FAILURE");
      }
    }
  );

  app.post<{
    Body: { storyboard_version: number; clip_job_ids: string[]; client_request_id: string };
  }>(
    "/api/v1/media/video-assembly",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          {
            storyboard_version: Type.Integer({ minimum: 1 }),
            clip_job_ids: Type.Array(Type.String({ format: "uuid" }), {
              minItems: 2,
              maxItems: VIDEO_ASSEMBLY_MAX_CLIPS
            }),
            client_request_id: Type.String({ minLength: 1, maxLength: 128 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      try {
        return reply
          .code(202)
          .send(
            service.enqueueVideoAssembly(
              identityFor(request).owner_id,
              request.body,
              extractHeaderRequestId(request)
            )
          );
      } catch (error) {
        return mapMediaRouteError(reply, error, "MEDIA_FAILURE");
      }
    }
  );

  app.post(
    "/api/v1/media/images",
    {
      schema: {
        body: Type.Object(
          {
            prompt: Type.String({ minLength: 1, maxLength: 2000 }),
            mask_base64: Type.Optional(Type.String({ minLength: 1, maxLength: 2_000_000 })),
            source_sha256: Type.Optional(Type.String({ pattern: "^[a-f0-9]{64}$" })),
            references: Type.Optional(Type.Array(ChatImageAttachmentSchema, { maxItems: 2 })),
            source_job_id: Type.Optional(Type.String({ format: "uuid" })),
            studio_parallel: Type.Optional(Type.Boolean()),
            explicit_paid_consent: Type.Boolean(),
            client_request_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
            size: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
            resolution: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
            aspect_ratio: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
            quality: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
            format: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
            output_format: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
            count: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
            n: Type.Optional(Type.Integer({ minimum: 1, maximum: 10 })),
            reference_image: Type.Optional(Type.Unknown()),
            reference_image_url: Type.Optional(Type.String({ maxLength: 2048 })),
            reference_image_base64: Type.Optional(Type.String({ maxLength: 2_000_000 }))
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const body = request.body as {
        prompt: string;
        mask_base64?: string;
        source_sha256?: string;
        references?: ChatImageAttachment[];
        source_job_id?: string;
        studio_parallel?: boolean;
        explicit_paid_consent: boolean;
        client_request_id?: string;
        size?: string;
        resolution?: string;
        aspect_ratio?: string;
        quality?: string;
        format?: string;
        output_format?: string;
        count?: number;
        n?: number;
        reference_image?: unknown;
        reference_image_url?: string;
        reference_image_base64?: string;
      };
      if (!body.prompt || !body.prompt.trim()) return bad(reply, 400, "TEXT_REQUIRED");
      try {
        const job = service.enqueue(
          identityFor(request).owner_id,
          "image",
          body.prompt,
          body.explicit_paid_consent,
          {
            client_request_id: extractHeaderRequestId(request),
            source_job_id: body.source_job_id,
            studio_parallel: body.studio_parallel,
            mask_base64: body.mask_base64,
            source_sha256: body.source_sha256,
            size: body.size,
            resolution: body.resolution,
            aspect_ratio: body.aspect_ratio,
            quality: body.quality,
            format: body.format,
            output_format: body.output_format,
            count: body.count,
            n: body.n,
            reference_image: body.reference_image,
            reference_image_url: body.reference_image_url,
            reference_image_base64: body.reference_image_base64
          },
          body.references
        );
        return reply.code(202).send(job);
      } catch (error) {
        return mapMediaRouteError(reply, error, "MEDIA_FAILURE");
      }
    }
  );

  app.post(
    "/api/v1/media/speech",
    {
      schema: {
        body: Type.Object(
          {
            text: Type.String({ minLength: 1, maxLength: 4096 }),
            explicit_paid_consent: Type.Boolean(),
            client_request_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
            voice: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
            format: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
            response_format: Type.Optional(Type.String({ minLength: 1, maxLength: 16 })),
            speed: Type.Optional(Type.Number())
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const body = request.body as {
        text: string;
        explicit_paid_consent: boolean;
        client_request_id?: string;
        voice?: string;
        format?: string;
        response_format?: string;
        speed?: number;
      };
      if (!body.text || !body.text.trim()) return bad(reply, 400, "TEXT_REQUIRED");
      try {
        const job = service.enqueue(
          identityFor(request).owner_id,
          "speech",
          body.text,
          body.explicit_paid_consent,
          {
            client_request_id: extractHeaderRequestId(request),
            voice: body.voice,
            format: body.format,
            response_format: body.response_format,
            speed: body.speed
          }
        );
        return reply.code(202).send(job);
      } catch (error) {
        return mapMediaRouteError(reply, error, "MEDIA_FAILURE");
      }
    }
  );

  app.post<{
    Body: {
      mime: string;
      audio_base64: string;
      explicit_paid_consent: boolean;
      client_request_id?: string;
      language?: string;
      duration_seconds?: number;
    };
  }>(
    "/api/v1/media/transcriptions",
    {
      bodyLimit: 2_002_048,
      schema: {
        body: Type.Object(
          {
            mime: Type.String({ minLength: 1, maxLength: 64 }),
            audio_base64: Type.String({
              minLength: 4,
              maxLength: 2_000_000,
              pattern: "^[A-Za-z0-9+/]+={0,2}$"
            }),
            explicit_paid_consent: Type.Boolean(),
            client_request_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
            language: Type.Optional(Type.String({ minLength: 2, maxLength: 16 })),
            duration_seconds: Type.Optional(Type.Number())
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const bytes = Buffer.from(request.body.audio_base64, "base64");
      try {
        return reply.code(202).send(
          service.enqueueTranscription(
            identityFor(request).owner_id,
            bytes,
            request.body.mime as MediaAudioMime,
            request.body.explicit_paid_consent,
            {
              client_request_id: extractHeaderRequestId(request),
              language: request.body.language,
              duration_seconds: request.body.duration_seconds
            }
          )
        );
      } catch (error) {
        return mapMediaRouteError(reply, error, "TRANSCRIPTION_FAILED");
      }
    }
  );

  app.get<{ Params: Id }>(
    "/api/v1/media/jobs/:id",
    { schema: { params } },
    (request, reply) =>
      service.get(request.params.id, identityFor(request).owner_id) ??
      bad(reply, 404, "MEDIA_NOT_FOUND")
  );

  app.delete<{ Params: Id }>(
    "/api/v1/media/jobs/:id",
    { schema: { params } },
    (request, reply) =>
      service.cancel(request.params.id, identityFor(request).owner_id) ??
      bad(reply, 404, "MEDIA_NOT_FOUND")
  );

  // Explicit deletion of an owned asset/job, distinct from cancellation (which retains history).
  app.delete<{ Params: Id }>(
    "/api/v1/media/assets/:id",
    { schema: { params } },
    async (request, reply) =>
      (await service.delete(request.params.id, identityFor(request).owner_id))
        ? { deleted: true }
        : bad(reply, 404, "MEDIA_NOT_FOUND")
  );

  app.get<{ Params: Id; Querystring: { download?: string } }>(
    "/api/v1/media/assets/:id",
    {
      schema: {
        params,
        querystring: Type.Object(
          { download: Type.Optional(Type.Literal("1")) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const asset = service.asset(request.params.id, identityFor(request).owner_id);
      if (!asset) return bad(reply, 404, "MEDIA_NOT_FOUND");
      reply.header("Cache-Control", "private, no-store");
      reply.header("X-Content-Type-Options", "nosniff");
      reply.header("Content-Security-Policy", "default-src 'none'; sandbox");
      if (request.query.download === "1")
        reply.header(
          "Content-Disposition",
          `attachment; filename="kosmora-${request.params.id}.${asset.extension}"`
        );
      if (asset.mime.startsWith("audio/") || asset.mime === "video/mp4") {
        reply.header("Accept-Ranges", "bytes");
        if (request.headers.range && !request.headers["if-range"]) {
          const selected = mediaRange(request.headers.range, asset.bytes.length);
          if (!selected)
            return reply.code(416).header("Content-Range", `bytes */${asset.bytes.length}`).send();
          return reply
            .code(206)
            .type(asset.mime)
            .header(
              "Content-Range",
              `bytes ${selected.first}-${selected.last}/${asset.bytes.length}`
            )
            .send(asset.bytes.subarray(selected.first, selected.last + 1));
        }
      }
      return reply.type(asset.mime).send(asset.bytes);
    }
  );
}
