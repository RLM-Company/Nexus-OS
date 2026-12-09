import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import {
  PresentationError,
  type PresentationManifestStore,
  type PresentationReferenceStore,
  type PresentationRenderStore,
  type PresentationStore
} from "@cosmora/db";
import { Type } from "typebox";
import { MediaCapabilityError } from "@cosmora/model-gateway";
import type { MediaService } from "./media/media-service.js";
import { presentationRenderInput } from "./presentation-render-input.js";

export function registerPresentationRenderRoutes(options: {
  app: FastifyInstance;
  decks: PresentationStore;
  manifests: PresentationManifestStore;
  refs: PresentationReferenceStore;
  renders: PresentationRenderStore;
  media: MediaService;
  identityFor: (request: FastifyRequest) => IdentityContext;
}): void {
  const { app, decks, manifests, refs, renders, media, identityFor } = options;
  const url = "/api/v1/presentations/:id/renders";
  const uuid = Type.String({ format: "uuid" });
  const params = Type.Object({ id: uuid, slideId: Type.String({ minLength: 1, maxLength: 80 }) });
  const versions = { version: Type.Integer({ minimum: 1 }), deck_version: Type.Integer({ minimum: 1 }) };
  const fields = { ...versions, attempt: uuid };
  type Input = { version: number; deck_version: number; attempt: string };
  type Params = { id: string; slideId: string };
  const fail = (reply: FastifyReply, cause: unknown) => {
    if (cause instanceof PresentationError) {
      return reply.code(cause.code === "NOT_FOUND" ? 404 : cause.code === "CONFLICT" ? 409 : cause.code === "OWNER_DATA_FENCED" ? 423 : cause.code === "LIMIT_EXCEEDED" ? 413 : 400)
        .send({ error: { code: cause.code } });
    }
    if (cause instanceof MediaCapabilityError)
      return reply.code(400).send({ error: { code: cause.code, reason: cause.reason } });
    const code = cause instanceof Error ? cause.message : "";
    if (["MEDIA_BUSY", "IDEMPOTENCY_CONFLICT"].includes(code))
      return reply.code(409).send({ error: { code } });
    if (["MEDIA_UNAVAILABLE", "IMAGE_EDITING_UNAVAILABLE", "MEDIA_LIMIT", "IMAGE_REFERENCES_INVALID"].includes(code))
      return reply.code(503).send({ error: { code } });
    throw cause;
  };
  const bind = (owner: string, id: string, slideId: string, body: Input) => {
    const deck = decks.get(owner, id);
    const saved = manifests.get(owner, id);
    if (!saved || saved.version !== body.version || saved.deck_version !== deck.version || deck.version !== body.deck_version)
      throw new PresentationError("CONFLICT");
    const input = presentationRenderInput(owner, id, deck.version, saved.manifest, slideId, refs);
    return { deck, saved, input, key: input.prefix + body.attempt };
  };
  const candidate = (owner: string, bound: ReturnType<typeof bind>, jobId: string) => {
    const job = media.get(jobId, owner);
    if (!job || job.kind !== "image" || job.client_request_id !== bound.key ||
        job.request_fingerprint !== bound.input.expectedMediaFingerprint)
      throw new PresentationError("NOT_FOUND");
    return job;
  };
  const present = (job: ReturnType<typeof candidate>) => ({
    job_id: job.id, status: job.status, error_code: job.error_code,
    provider: job.provider ?? null, model: job.model ?? null, asset: job.asset
  });
  app.get<{ Params: { id: string } }>(url, { schema: { params: Type.Object({ id: uuid }) } }, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      const owner = identityFor(request).owner_id;
      const deck = decks.get(owner, request.params.id);
      const saved = manifests.get(owner, deck.id);
      if (!saved || saved.deck_version !== deck.version || !saved.manifest.plan)
        throw new PresentationError("CONFLICT");
      const jobs = media.list(owner);
      return {
        version: saved.version,
        deck_version: deck.version,
        aspect_ratio: saved.manifest.aspect_ratio,
        slides: saved.manifest.plan.map((slide) => {
          const selected = saved.manifest.slides.find((entry) => entry.slide_id === slide.slide_id)?.render_id;
          try {
            const input = presentationRenderInput(owner, deck.id, deck.version, saved.manifest, slide.slide_id, refs);
            return {
              slide_id: slide.slide_id, title: slide.title, render_id: selected ?? null,
              native_ratio: input.options.aspect_ratio, design_excerpted: input.designExcerpted,
              candidates: jobs.filter((job) => job.kind === "image" &&
                job.client_request_id?.startsWith(input.prefix) &&
                job.request_fingerprint === input.expectedMediaFingerprint).slice(0, 10)
                .map((job) => ({ ...present(job), attempt: job.client_request_id!.slice(input.prefix.length) }))
            };
          } catch (cause) {
            if (!(cause instanceof PresentationError)) throw cause;
            return { slide_id: slide.slide_id, title: slide.title, render_id: selected ?? null, issue: cause.code, candidates: [] };
          }
        })
      };
    } catch (cause) {
      return fail(reply, cause);
    }
  });
  app.post<{ Params: Params; Body: Input & { consent: true; native_ratio_acknowledged: true; design_excerpt_acknowledged: boolean } }>(
    `${url}/:slideId/generate`,
    { schema: { params, body: Type.Object({ ...fields, consent: Type.Literal(true), native_ratio_acknowledged: Type.Literal(true), design_excerpt_acknowledged: Type.Boolean() }, { additionalProperties: false }) } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (request.headers["x-kosmora-media-consent"] !== "explicit")
        return reply.code(403).send({ error: { code: "EXPLICIT_HEADER_REQUIRED" } });
      try {
        const owner = identityFor(request).owner_id;
        const bound = bind(owner, request.params.id, request.params.slideId, request.body);
        if (bound.input.designExcerpted && !request.body.design_excerpt_acknowledged)
          return reply.code(400).send({ error: { code: "DESIGN_EXCERPT_REVIEW_REQUIRED" } });
        const job = media.enqueue(owner, "image", bound.input.prompt, true,
          { ...bound.input.options, client_request_id: bound.key }, bound.input.references);
        return reply.code(202).send(present(job));
      } catch (cause) {
        return fail(reply, cause);
      }
    }
  );
  app.post<{ Params: Params; Body: Input & { job_id: string; reviewed: true } }>(
    `${url}/:slideId/accept`,
    { schema: { params, body: Type.Object({ ...fields, job_id: uuid, reviewed: Type.Literal(true) }, { additionalProperties: false }) } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = identityFor(request).owner_id;
        const bound = bind(owner, request.params.id, request.params.slideId, request.body);
        const job = candidate(owner, bound, request.body.job_id);
        if (job.status !== "done" || !job.asset?.sha256 || !job.provider || !job.model)
          throw new PresentationError("CONFLICT");
        const asset = media.asset(job.id, owner);
        if (!asset || (asset.mime !== "image/png" && asset.mime !== "image/jpeg"))
          throw new PresentationError("INVALID_DECK");
        const render = renders.put(owner, bound.deck.id, request.params.slideId, bound.deck.version, asset.mime, asset.bytes);
        if (render.sha256 !== job.asset.sha256) throw new PresentationError("INVALID_DECK");
        const next = manifests.save(owner, bound.deck.id, bound.saved.version, bound.deck.version, {
          ...bound.saved.manifest,
          slides: bound.saved.manifest.slides.map((slide) => slide.slide_id === request.params.slideId ? { ...slide, render_id: render.id } : slide)
        });
        return { version: next.version, render, job_id: job.id, provider: job.provider, model: job.model };
      } catch (cause) {
        return fail(reply, cause);
      }
    }
  );
  app.get<{ Params: { id: string; renderId: string } }>(
    `${url}/:renderId/image`,
    { schema: { params: Type.Object({ id: uuid, renderId: uuid }) } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const { render, bytes } = renders.read(identityFor(request).owner_id, request.params.renderId);
        if (render.presentation_id !== request.params.id) throw new PresentationError("NOT_FOUND");
        return reply.header("X-Content-Type-Options", "nosniff").type(render.mime).send(bytes);
      } catch (cause) {
        return fail(reply, cause);
      }
    }
  );
}
