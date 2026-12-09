import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { IdentityContext, ChatImageAttachment } from "@cosmora/contracts";
import { ImageStudioError, STUDIO_LOCKS, type ImageStudioStore } from "@cosmora/db";
import { Type } from "typebox";
import type { MediaService } from "./media-service.js";
import { extractHeaderRequestId, mapMediaRouteError } from "./media-routes.js";
import { profileImagePrompt } from "./image-studio-profile-input.js";

export function registerImageStudioLibraryRoutes(
  app: FastifyInstance,
  store: ImageStudioStore,
  identityFor: (request: FastifyRequest) => IdentityContext,
  media?: MediaService
): void {
  const root = "/api/v1/media/image-studio";
  const uuid = Type.String({ format: "uuid" });
  const params = Type.Object({ id: uuid });
  const fail = (reply: FastifyReply, error: unknown) => {
    if (!(error instanceof ImageStudioError)) throw error;
    return reply
      .code(
        error.code === "NOT_FOUND"
          ? 404
          : error.code === "CONFLICT" || error.code === "REFERENCE_IN_USE"
            ? 409
            : error.code === "OWNER_DATA_FENCED"
              ? 423
              : error.code === "LIMIT_EXCEEDED"
                ? 413
                : 400
      )
      .send({ error: { code: error.code } });
  };
  const owner = (req: FastifyRequest) => identityFor(req).owner_id;
  app.get(root + "/library", (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    return { references: store.references(owner(req)), profiles: store.profiles(owner(req)) };
  });
  app.post<{ Body: ChatImageAttachment }>(
    root + "/references",
    {
      bodyLimit: 1_400_000,
      schema: {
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
    (req, reply) => {
      try {
        return reply.code(201).send(store.addReference(owner(req), req.body));
      } catch (error) {
        return fail(reply, error);
      }
    }
  );
  app.get<{ Params: { id: string } }>(
    root + "/references/:id/image",
    { schema: { params } },
    (req, reply) => {
      try {
        const { reference, bytes } = store.reference(owner(req), req.params.id);
        return reply
          .header("Cache-Control", "private, no-store")
          .header("X-Content-Type-Options", "nosniff")
          .header("Content-Security-Policy", "default-src 'none'; sandbox")
          .type(reference.mime)
          .send(bytes);
      } catch (error) {
        return fail(reply, error);
      }
    }
  );
  app.delete<{ Params: { id: string } }>(
    root + "/references/:id",
    { schema: { params } },
    (req, reply) => {
      try {
        store.deleteReference(owner(req), req.params.id);
        return reply.code(204).send();
      } catch (error) {
        return fail(reply, error);
      }
    }
  );
  if (media)
    app.post<{
      Params: { id: string };
      Body: {
        version: number;
        prompt: string;
        aspect_ratio: string;
        quality: string;
        format: string;
        explicit_paid_consent: true;
        client_request_id: string;
      };
    }>(
      root + "/profiles/:id/generate",
      {
        schema: {
          params,
          body: Type.Object(
            {
              version: Type.Integer({ minimum: 1 }),
              prompt: Type.String({ minLength: 1, maxLength: 2000 }),
              aspect_ratio: Type.String({ minLength: 1, maxLength: 16 }),
              quality: Type.String({ minLength: 1, maxLength: 16 }),
              format: Type.String({ minLength: 1, maxLength: 16 }),
              explicit_paid_consent: Type.Literal(true),
              client_request_id: Type.String({ minLength: 1, maxLength: 128 })
            },
            { additionalProperties: false }
          )
        }
      },
      (req, reply) => {
        reply.header("Cache-Control", "private, no-store");
        if (req.headers["x-kosmora-media-consent"] !== "explicit")
          return reply.code(403).send({ error: { code: "EXPLICIT_HEADER_REQUIRED" } });
        try {
          const { profile, references } = store.resolve(
            owner(req),
            req.params.id,
            req.body.version
          );
          const prompt = profileImagePrompt(profile, req.body.prompt);
          const job = media.enqueue(
            owner(req),
            "image",
            prompt,
            true,
            {
              client_request_id: extractHeaderRequestId(req),
              studio_parallel: true,
              studio_profile: { id: profile.id, version: profile.version },
              aspect_ratio: req.body.aspect_ratio,
              quality: req.body.quality,
              format: req.body.format,
              count: 1
            },
            references
          );
          return reply.code(202).send(job);
        } catch (error) {
          return error instanceof ImageStudioError
            ? fail(reply, error)
            : mapMediaRouteError(reply, error, "MEDIA_FAILURE");
        }
      }
    );
  if (media) {
    const collections = root + "/collections";
    const content = {
      name: Type.String({ minLength: 1, maxLength: 100 }),
      job_ids: Type.Array(uuid, { maxItems: 100, uniqueItems: true })
    };
    const verified = (ownerId: string, id: string) => {
      const job = media.get(id, ownerId);
      return (
        job?.kind === "image" &&
        job.status === "done" &&
        Boolean(job.asset && media.asset(id, ownerId))
      );
    };
    app.get(collections, (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      return { items: store.collections(owner(req)) };
    });
    app.post<{ Body: { name: string; job_ids: string[] } }>(
      collections,
      { schema: { body: Type.Object(content, { additionalProperties: false }) } },
      (req, reply) => {
        try {
          const id = owner(req);
          return reply
            .code(201)
            .send(
              store.saveCollection(id, null, 0, req.body.name, req.body.job_ids, (job) =>
                verified(id, job)
              )
            );
        } catch (error) {
          return fail(reply, error);
        }
      }
    );
    app.put<{ Params: { id: string }; Body: { version: number; name: string; job_ids: string[] } }>(
      collections + "/:id",
      {
        schema: {
          params,
          body: Type.Object(
            { ...content, version: Type.Integer({ minimum: 1 }) },
            { additionalProperties: false }
          )
        }
      },
      (req, reply) => {
        try {
          const id = owner(req);
          return store.saveCollection(
            id,
            req.params.id,
            req.body.version,
            req.body.name,
            req.body.job_ids,
            (job) => verified(id, job)
          );
        } catch (error) {
          return fail(reply, error);
        }
      }
    );
    app.delete<{ Params: { id: string }; Querystring: { version: number } }>(
      collections + "/:id",
      {
        schema: {
          params,
          querystring: Type.Object(
            { version: Type.Integer({ minimum: 1 }) },
            { additionalProperties: false }
          )
        }
      },
      (req, reply) => {
        try {
          store.deleteCollection(owner(req), req.params.id, req.query.version);
          return reply.code(204).send();
        } catch (error) {
          return fail(reply, error);
        }
      }
    );
  }
  const profile = Type.Object(
    {
      name: Type.String({ minLength: 1, maxLength: 100 }),
      kind: Type.Union([Type.Literal("character"), Type.Literal("style"), Type.Literal("brand")]),
      description: Type.String({ minLength: 1, maxLength: 800 }),
      locks: Type.Array(Type.Union(STUDIO_LOCKS.map((lock) => Type.Literal(lock))), {
        minItems: 1,
        maxItems: 8,
        uniqueItems: true
      }),
      reference_ids: Type.Array(uuid, { minItems: 1, maxItems: 2, uniqueItems: true })
    },
    { additionalProperties: false }
  );
  app.post<{ Body: unknown }>(root + "/profiles", { schema: { body: profile } }, (req, reply) => {
    try {
      return reply.code(201).send(store.saveProfile(owner(req), null, 0, req.body));
    } catch (error) {
      return fail(reply, error);
    }
  });
  app.put<{ Params: { id: string }; Body: { version: number; profile: unknown } }>(
    root + "/profiles/:id",
    {
      schema: {
        params,
        body: Type.Object(
          { version: Type.Integer({ minimum: 1 }), profile },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      try {
        return store.saveProfile(owner(req), req.params.id, req.body.version, req.body.profile);
      } catch (error) {
        return fail(reply, error);
      }
    }
  );
  app.delete<{ Params: { id: string }; Querystring: { version: number } }>(
    root + "/profiles/:id",
    {
      schema: {
        params,
        querystring: Type.Object(
          { version: Type.Integer({ minimum: 1 }) },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      try {
        store.deleteProfile(owner(req), req.params.id, req.query.version);
        return reply.code(204).send();
      } catch (error) {
        return fail(reply, error);
      }
    }
  );
}
