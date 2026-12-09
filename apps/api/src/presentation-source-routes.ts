import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import {
  PresentationError,
  type PresentationManifest,
  type PresentationManifestStore,
  type PresentationStore
} from "@cosmora/db";
import { Type } from "typebox";

export function registerPresentationSourceRoutes(
  app: FastifyInstance,
  decks: PresentationStore,
  manifests: PresentationManifestStore,
  identityFor: (request: FastifyRequest) => IdentityContext
): void {
  const url = "/api/v1/presentations/:id/source";
  const params = Type.Object({ id: Type.String({ format: "uuid" }) });
  const replyError = (
    reply: { code: (status: number) => { send: (body: unknown) => unknown } },
    error: unknown
  ) => {
    if (!(error instanceof PresentationError)) throw error;
    const status =
      error.code === "NOT_FOUND"
        ? 404
        : error.code === "CONFLICT"
          ? 409
          : error.code === "OWNER_DATA_FENCED"
            ? 423
            : error.code === "LIMIT_EXCEEDED"
              ? 413
              : 400;
    return reply.code(status).send({ error: { code: error.code } });
  };
  const projection = (owner: string, id: string) => {
    const deck = decks.get(owner, id);
    const saved = manifests.get(owner, id);
    return {
      version: saved?.version ?? 0,
      deck_version: deck.version,
      source_mode: saved?.manifest.source_mode ?? "generate",
      source_text: saved?.manifest.source_text ?? "",
      preserve_text: saved?.manifest.preserve_text ?? true
    };
  };
  app.get<{ Params: { id: string } }>(url, { schema: { params } }, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      return projection(identityFor(request).owner_id, request.params.id);
    } catch (error) {
      return replyError(reply, error);
    }
  });
  app.put<{
    Params: { id: string };
    Body: {
      version: number;
      deck_version: number;
      source_mode: "provided" | "generate";
      source_text: string;
      preserve_text: boolean;
    };
  }>(
    url,
    {
      bodyLimit: 256_000,
      schema: {
        params,
        body: Type.Object(
          {
            version: Type.Integer({ minimum: 0 }),
            deck_version: Type.Integer({ minimum: 1 }),
            source_mode: Type.Union([Type.Literal("provided"), Type.Literal("generate")]),
            source_text: Type.String({ maxLength: 40_000 }),
            preserve_text: Type.Boolean()
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = identityFor(request).owner_id;
        const id = request.params.id;
        const deck = decks.get(owner, id);
        const saved = manifests.get(owner, id);
        const { version, deck_version, source_mode, source_text, preserve_text } = request.body;
        if (deck.version !== deck_version || (saved?.version ?? 0) !== version)
          throw new PresentationError("CONFLICT");
        if (
          typeof source_text !== "string" ||
          source_text.length > 40_000 ||
          Array.from(source_text).some((character) => {
            const code = character.charCodeAt(0);
            return code === 127 || (code < 32 && ![9, 10, 13].includes(code));
          }) ||
          (source_mode === "generate" && source_text !== "") ||
          (source_mode === "provided" && !source_text.trim())
        )
          throw new PresentationError("INVALID_DECK");
        const previous = saved?.manifest;
        const unchanged =
          previous &&
          saved?.deck_version === deck.version &&
          previous.source_mode === source_mode &&
          previous.source_text === source_text &&
          previous.preserve_text === preserve_text;
        const next: PresentationManifest = {
          source_mode,
          source_text,
          preserve_text,
          reference_mode: previous?.reference_mode ?? "automatic",
          ...(previous?.reference_ids ? { reference_ids: previous.reference_ids } : {}),
          ...(unchanged && previous?.reference_analysis
            ? { reference_analysis: previous.reference_analysis }
            : {}),
          design: previous?.design ?? "",
          ...(unchanged && previous?.design_passport
            ? { design_passport: previous.design_passport }
            : {}),
          aspect_ratio: previous?.aspect_ratio ?? "16:9",
          quality: previous?.quality ?? "standard",
          numbering: previous?.numbering ?? false,
          ...(unchanged && previous?.plan ? { plan: previous.plan } : {}),
          slides: deck.slides.map((slide) => {
            const prior = previous?.slides.find((item) => item.slide_id === slide.id);
            return {
              slide_id: slide.id,
              direction: prior?.direction ?? "",
              render_id: unchanged ? (prior?.render_id ?? null) : null,
              ...(unchanged && prior?.review ? { review: prior.review } : {})
            };
          })
        };
        manifests.save(owner, id, version, deck_version, next);
        return projection(owner, id);
      } catch (error) {
        return replyError(reply, error);
      }
    }
  );
}
