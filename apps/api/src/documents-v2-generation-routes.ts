import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import {
  DocumentsV2StorageError,
  DocumentSourceError,
  type DocumentPageStore,
  type DocumentsV2Store
} from "@cosmora/db";
import {
  applyDocumentSectionProposal,
  parseDocumentSectionProposal,
  type DocumentSelection
} from "@cosmora/core";
import { Type } from "typebox";
import { prepareDocumentReview, type ReviewInput } from "./documents-v2-review-context.js";
import type { DocumentsV2GenerationService } from "./documents-v2-generation-service.js";

type Project = { projectId: string };
type Document = Project & { documentId: string };
type Job = Document & { jobId: string };
type Start = { id: string; revision: number; brief: string; consent: true };
type Section = Start & { plan_id: string; block_id: string; approved: true };
type Apply = { revision: number; job_ids: string[]; replace_existing: boolean; approved: true };
const entity = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" });
const uuid = Type.String({ pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" });
const projectId = Type.String({ minLength: 1, maxLength: 120 });
const docParams = Type.Object({ projectId, documentId: uuid });
const jobParams = Type.Object({ projectId, documentId: uuid, jobId: uuid });
const revision = Type.Integer({ minimum: 1 });
const start = {
  id: uuid,
  revision,
  brief: Type.String({ minLength: 1, maxLength: 6000 }),
  consent: Type.Literal(true)
};
const base = "/api/v1/projects/:projectId/documents-v2/documents/:documentId";
const generation = base + "/generation";
const errors = (reply: FastifyReply, cause: unknown) => {
  if (cause instanceof DocumentSourceError) {
    return reply
      .code(
        {
          NOT_FOUND: 404,
          CONFLICT: 409,
          INVALID_FILE: 400,
          LIMIT: 413,
          OWNER_DATA_FENCED: 423,
          CORRUPT: 500
        }[cause.code]
      )
      .send({ error: { code: cause.code } });
  }
  if (cause instanceof DocumentsV2StorageError) {
    const status = {
      NOT_FOUND: 404,
      CONFLICT: 409,
      INVALID_DOCUMENT: 400,
      LIMIT: 413,
      OWNER_DATA_FENCED: 423,
      CORRUPT: 500
    }[cause.code];
    return reply.code(status).send({ error: { code: cause.code } });
  }
  if (
    cause instanceof Error &&
    /^(?:DOCUMENT_GENERATION_[A-Z_]+|GENERATION_[A-Z_]+|INVALID_GENERATION_RESULT)$/u.test(
      cause.message
    )
  ) {
    const status =
      cause.message === "GENERATION_DISPATCH_DENIED"
        ? 403
        : cause.message === "DOCUMENT_GENERATION_STALE" ||
            cause.message === "GENERATION_PLAN_MISMATCH" ||
            cause.message === "DOCUMENT_GENERATION_REPLACE_REQUIRES_APPROVAL" ||
            cause.message === "DOCUMENT_GENERATION_CITED_BLOCK"
          ? 409
          : 400;
    return reply.code(status).send({ error: { code: cause.message } });
  }
  throw cause;
};

export function registerDocumentGenerationRoutes(
  app: FastifyInstance,
  documents: DocumentsV2Store,
  service: DocumentsV2GenerationService | undefined,
  identityFor: (request: FastifyRequest) => IdentityContext,
  pages?: DocumentPageStore
) {
  const scope = (req: FastifyRequest<{ Params: Project }>) => ({
    project_id: req.params.projectId,
    owner_id: identityFor(req).owner_id
  });
  const unavailable = (reply: FastifyReply) =>
    reply.code(503).send({ error: { code: "GENERATION_UNAVAILABLE" } });
  app.get<{ Params: Project }>(
    "/api/v1/projects/:projectId/documents-v2/documents",
    { schema: { params: Type.Object({ projectId }) } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return { documents: documents.list(scope(req)) };
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.get<{ Params: Document }>(base, { schema: { params: docParams } }, (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      return documents.get(scope(req), req.params.documentId);
    } catch (error) {
      return errors(reply, error);
    }
  });
  app.get<{ Params: Document }>(generation, { schema: { params: docParams } }, (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    try {
      const owner = scope(req);
      documents.get(owner, req.params.documentId);
      return {
        available: service?.available(owner) ?? false,
        jobs: service?.jobs.list(owner, req.params.documentId) ?? []
      };
    } catch (error) {
      return errors(reply, error);
    }
  });
  app.post<{ Params: Document; Body: Start }>(
    generation + "/plan",
    {
      bodyLimit: 32000,
      schema: { params: docParams, body: Type.Object(start, { additionalProperties: false }) }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!service) return unavailable(reply);
      try {
        return reply
          .code(202)
          .send(service.startPlan(scope(req), { ...req.body, document_id: req.params.documentId }));
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.post<{ Params: Document; Body: Section }>(
    generation + "/section",
    {
      bodyLimit: 32000,
      schema: {
        params: docParams,
        body: Type.Object(
          { ...start, plan_id: uuid, block_id: entity, approved: Type.Literal(true) },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!service) return unavailable(reply);
      try {
        return reply
          .code(202)
          .send(
            service.startSection(scope(req), { ...req.body, document_id: req.params.documentId })
          );
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.post<{ Params: Document; Body: Start & DocumentSelection }>(
    generation + "/selection",
    {
      bodyLimit: 32000,
      schema: {
        params: docParams,
        body: Type.Object(
          {
            ...start,
            block_id: entity,
            start_utf16: Type.Integer({ minimum: 0, maximum: 100000 }),
            end_utf16: Type.Integer({ minimum: 1, maximum: 100000 })
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!service) return unavailable(reply);
      try {
        return reply
          .code(202)
          .send(
            service.startSelection(scope(req), { ...req.body, document_id: req.params.documentId })
          );
      } catch (cause) {
        return errors(reply, cause);
      }
    }
  );
  app.post<{ Params: Document; Body: Start & ReviewInput }>(
    generation + "/review",
    {
      bodyLimit: 32000,
      schema: {
        params: docParams,
        body: Type.Object(
          {
            ...start,
            mode: Type.Union([
              Type.Literal("compare"),
              Type.Literal("critique"),
              Type.Literal("search"),
              Type.Literal("semantic")
            ]),
            ranges: Type.Array(
              Type.Object(
                {
                  source_id: uuid,
                  first_page: Type.Integer({ minimum: 1, maximum: 10000 }),
                  last_page: Type.Integer({ minimum: 1, maximum: 10000 })
                },
                { additionalProperties: false }
              ),
              { maxItems: 6 }
            ),
            block_offset: Type.Integer({ minimum: 0, maximum: 100000 }),
            block_count: Type.Integer({ minimum: 0, maximum: 40 })
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!service || !pages) return unavailable(reply);
      try {
        const owner = scope(req);
        service.assertAllowed(owner);
        const doc = documents.get(owner, req.params.documentId);
        if (doc.revision !== req.body.revision) throw new DocumentsV2StorageError("CONFLICT");
        const context = prepareDocumentReview(pages, owner, doc, req.body);
        return reply
          .code(202)
          .send(service.startReview(owner, { ...req.body, document_id: doc.id }, context));
      } catch (cause) {
        return errors(reply, cause);
      }
    }
  );
  app.get<{ Params: Job }>(
    generation + "/jobs/:jobId",
    { schema: { params: jobParams } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!service) return unavailable(reply);
      try {
        return service.jobs.get(scope(req), req.params.documentId, req.params.jobId);
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.delete<{ Params: Job }>(
    generation + "/jobs/:jobId",
    { schema: { params: jobParams } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!service) return unavailable(reply);
      try {
        return service.cancel(scope(req), req.params.documentId, req.params.jobId);
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.post<{ Params: Document; Body: Apply }>(
    generation + "/apply",
    {
      bodyLimit: 4096,
      schema: {
        params: docParams,
        body: Type.Object(
          {
            revision,
            job_ids: Type.Array(uuid, { minItems: 1, maxItems: 20, uniqueItems: true }),
            replace_existing: Type.Boolean(),
            approved: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!service) return unavailable(reply);
      try {
        const owner = scope(req),
          id = req.params.documentId;
        service.assertAllowed(owner);
        const current = documents.get(owner, id);
        if (current.revision !== req.body.revision) throw new DocumentsV2StorageError("CONFLICT");
        const targets = new Set<string>();
        let document = current;
        for (const jobId of req.body.job_ids) {
          const job = service.jobs.get(owner, id, jobId);
          if (
            job.kind !== "section" ||
            job.status !== "succeeded" ||
            job.revision !== current.revision ||
            !job.block_id ||
            targets.has(job.block_id)
          )
            throw new DocumentsV2StorageError("CONFLICT");
          targets.add(job.block_id);
          const value = job.result as { paragraphs?: unknown } | null;
          const proposal = parseDocumentSectionProposal(current, job.block_id, {
            block_id: job.block_id,
            paragraphs: value?.paragraphs
          });
          const draft = applyDocumentSectionProposal(document, proposal, {
            replaceExisting: req.body.replace_existing
          });
          document = { ...draft, id, revision: current.revision };
        }
        // A single compare-and-swap revision after every proposed change has been validated.
        const { id: documentId, revision: previous, ...draft } = document;
        return documents.save(owner, documentId, previous, draft);
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
}
