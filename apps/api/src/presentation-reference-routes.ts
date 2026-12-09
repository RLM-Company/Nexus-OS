import { createHash } from "node:crypto";
import type { MediaService } from "./media/media-service.js";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import {
  PresentationError,
  type PresentationManifestStore,
  type PresentationReferenceStore,
  type PresentationStore
} from "@cosmora/db";
import { Type } from "typebox";

export function registerPresentationReferenceRoutes(
  app: FastifyInstance,
  decks: PresentationStore,
  manifests: PresentationManifestStore,
  refs: PresentationReferenceStore,
  identityFor: (request: FastifyRequest) => IdentityContext,
  media?: MediaService
): void {
  const url = "/api/v1/presentations/:id/references";
  const uuid = Type.String({ format: "uuid" });
  const params = Type.Object({ id: uuid });
  const error = (reply: FastifyReply, cause: unknown) => {
    if (!(cause instanceof PresentationError)) throw cause;
    const status =
      cause.code === "NOT_FOUND"
        ? 404
        : cause.code === "CONFLICT"
          ? 409
          : cause.code === "OWNER_DATA_FENCED"
            ? 423
            : cause.code === "LIMIT_EXCEEDED"
              ? 413
              : 400;
    return reply.code(status).send({ error: { code: cause.code } });
  };
  const projection = (owner: string, id: string) => {
    const deck = decks.get(owner, id);
    const saved = manifests.get(owner, id);
    return {
      items: refs.list(owner, id),
      selected: saved?.manifest.reference_ids ?? [],
      approved:
        saved?.deck_version === deck.version ? (saved.manifest.reference_analysis ?? null) : null,
      mode: saved?.manifest.reference_mode ?? "automatic",
      version: saved?.version ?? 0,
      deck_version: deck.version
    };
  };
  app.get<{ Params: { id: string } }>(url, { schema: { params } }, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      return projection(identityFor(request).owner_id, request.params.id);
    } catch (cause) {
      return error(reply, cause);
    }
  });
  app.post<{
    Params: { id: string };
    Body: {
      kind: "image";
      name: string;
      media_type: "image/png" | "image/jpeg";
      data_base64: string;
    };
  }>(
    url,
    {
      bodyLimit: 1_400_000,
      schema: {
        params,
        body: Type.Object(
          {
            kind: Type.Literal("image"),
            name: Type.String({ minLength: 1, maxLength: 160 }),
            media_type: Type.Union([Type.Literal("image/png"), Type.Literal("image/jpeg")]),
            data_base64: Type.String({ minLength: 4, maxLength: 1_333_336 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return reply
          .code(201)
          .send(refs.put(identityFor(request).owner_id, request.params.id, request.body));
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  if (media)
    app.post<{
      Params: { id: string };
      Body: { source_id: string; sha256: string; reviewed: true };
    }>(
      `${url}/from-studio`,
      {
        schema: {
          params,
          body: Type.Object(
            {
              source_id: uuid,
              sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
              reviewed: Type.Literal(true)
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        reply.header("Cache-Control", "private, no-store");
        try {
          const owner = identityFor(request).owner_id;
          decks.get(owner, request.params.id);
          const job = media.get(request.body.source_id, owner);
          const asset =
            job?.kind === "image" && job.status === "done" ? media.asset(job.id, owner) : null;
          if (!asset || !job) throw new PresentationError("NOT_FOUND");
          if (createHash("sha256").update(asset.bytes).digest("hex") !== request.body.sha256)
            throw new PresentationError("CONFLICT");
          if (asset.bytes.length > 1_000_000) throw new PresentationError("LIMIT_EXCEEDED");
          if (asset.mime !== "image/png" && asset.mime !== "image/jpeg")
            throw new PresentationError("INVALID_DECK");
          return reply.code(201).send(
            refs.put(owner, request.params.id, {
              kind: "image",
              name: `studio-${job.id}.${asset.extension}`,
              media_type: asset.mime,
              data_base64: asset.bytes.toString("base64")
            })
          );
        } catch (cause) {
          return error(reply, cause);
        }
      }
    );
  app.get<{ Params: { id: string; referenceId: string } }>(
    `${url}/:referenceId/image`,
    { schema: { params: Type.Object({ id: uuid, referenceId: uuid }) } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const { reference, bytes } = refs.read(
          identityFor(request).owner_id,
          request.params.referenceId
        );
        if (reference.presentation_id !== request.params.id)
          throw new PresentationError("NOT_FOUND");
        return reply.header("X-Content-Type-Options", "nosniff").type(reference.mime).send(bytes);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.put<{
    Params: { id: string };
    Body: {
      version: number;
      deck_version: number;
      mode: "automatic" | "upload" | "search";
      selected: string[];
    };
  }>(
    `${url}/selection`,
    {
      schema: {
        params,
        body: Type.Object(
          {
            version: Type.Integer({ minimum: 0 }),
            deck_version: Type.Integer({ minimum: 1 }),
            mode: Type.Union([
              Type.Literal("automatic"),
              Type.Literal("upload"),
              Type.Literal("search")
            ]),
            selected: Type.Array(uuid, { maxItems: 12, uniqueItems: true })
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
        const { version, deck_version, mode, selected } = request.body;
        if (deck.version !== deck_version || (saved?.version ?? 0) !== version)
          throw new PresentationError("CONFLICT");
        if (
          new Set(selected).size !== selected.length ||
          (mode === "automatic" && selected.length !== 0)
        )
          throw new PresentationError("INVALID_DECK");
        const previous = saved?.manifest;
        const unchanged =
          saved?.deck_version === deck.version &&
          previous?.reference_mode === mode &&
          JSON.stringify(previous?.reference_ids ?? []) === JSON.stringify(selected);
        manifests.save(owner, id, version, deck_version, {
          source_mode: previous?.source_mode ?? "generate",
          source_text: previous?.source_text ?? "",
          preserve_text: previous?.preserve_text ?? true,
          reference_mode: mode,
          reference_ids: selected,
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
        });
        return projection(owner, id);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
}
