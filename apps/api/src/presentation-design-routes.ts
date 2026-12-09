import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import {
  PresentationError,
  parsePresentationDesign,
  proposePresentationDesign,
  type PresentationManifestStore,
  type PresentationStore
} from "@cosmora/db";
import { Type } from "typebox";

export function registerPresentationDesignRoutes(
  app: FastifyInstance,
  decks: PresentationStore,
  manifests: PresentationManifestStore,
  identityFor: (request: FastifyRequest) => IdentityContext
): void {
  const url = "/api/v1/presentations/:id/design";
  const params = Type.Object({ id: Type.String({ format: "uuid" }) });
  const fail = (reply: FastifyReply, cause: unknown) => {
    if (!(cause instanceof PresentationError)) throw cause;
    return reply
      .code(
        cause.code === "NOT_FOUND"
          ? 404
          : cause.code === "CONFLICT"
            ? 409
            : cause.code === "OWNER_DATA_FENCED"
              ? 423
              : 400
      )
      .send({ error: { code: cause.code } });
  };
  const project = (owner: string, id: string) => {
    const deck = decks.get(owner, id);
    const saved = manifests.get(owner, id);
    const current = saved?.deck_version === deck.version ? saved.manifest : undefined;
    return {
      version: saved?.version ?? 0,
      deck_version: deck.version,
      passport: current?.design_passport ?? null,
      suggestion: proposePresentationDesign(current?.reference_analysis?.analysis),
      suggestion_origin: current?.reference_analysis ? "reference_observations" : "local_default",
      design: saved?.manifest.design ?? "",
      aspect_ratio: saved?.manifest.aspect_ratio ?? "16:9",
      quality: saved?.manifest.quality ?? "standard",
      numbering: saved?.manifest.numbering ?? false
    };
  };
  app.get<{ Params: { id: string } }>(url, { schema: { params } }, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      return project(identityFor(request).owner_id, request.params.id);
    } catch (cause) {
      return fail(reply, cause);
    }
  });
  app.put<{
    Params: { id: string };
    Body: {
      version: number;
      deck_version: number;
      passport: unknown;
      design: string;
      aspect_ratio: "16:9" | "4:3" | "9:16";
      quality: "draft" | "standard" | "high";
      numbering: boolean;
    };
  }>(
    url,
    {
      bodyLimit: 80_000,
      schema: {
        params,
        body: Type.Object(
          {
            version: Type.Integer({ minimum: 0 }),
            deck_version: Type.Integer({ minimum: 1 }),
            passport: Type.Unknown(),
            design: Type.String({ maxLength: 8000 }),
            aspect_ratio: Type.Union([
              Type.Literal("16:9"),
              Type.Literal("4:3"),
              Type.Literal("9:16")
            ]),
            quality: Type.Union([
              Type.Literal("draft"),
              Type.Literal("standard"),
              Type.Literal("high")
            ]),
            numbering: Type.Boolean()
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
        const { version, deck_version, design, aspect_ratio, quality, numbering } = request.body;
        if (deck.version !== deck_version || (saved?.version ?? 0) !== version)
          throw new PresentationError("CONFLICT");
        let passport;
        try {
          passport = parsePresentationDesign(request.body.passport);
        } catch {
          throw new PresentationError("INVALID_DECK");
        }
        const previous = saved?.manifest;
        const current = saved?.deck_version === deck.version;
        const unchanged =
          current &&
          previous?.design === design &&
          previous.aspect_ratio === aspect_ratio &&
          previous.quality === quality &&
          previous.numbering === numbering &&
          JSON.stringify(previous.design_passport) === JSON.stringify(passport);
        manifests.save(owner, id, version, deck_version, {
          source_mode: previous?.source_mode ?? "generate",
          source_text: previous?.source_text ?? "",
          preserve_text: previous?.preserve_text ?? true,
          reference_mode: previous?.reference_mode ?? "automatic",
          ...(previous?.reference_ids ? { reference_ids: previous.reference_ids } : {}),
          ...(current && previous?.reference_analysis
            ? { reference_analysis: previous.reference_analysis }
            : {}),
          design,
          design_passport: passport,
          aspect_ratio,
          quality,
          numbering,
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
        });
        return project(owner, id);
      } catch (cause) {
        return fail(reply, cause);
      }
    }
  );
}
