import { Readable } from "node:stream";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { IdentityContext } from "@cosmora/contracts";
import {
  DOCUMENT_SOURCE_LIMITS,
  DocumentSourceError,
  type DocumentSourceStore,
  type DocumentPageStore
} from "@cosmora/db";
import { registerDocumentTemplateRoutes } from "./documents-v2-template-routes.js";
import type { DocumentTemplateStore, DocumentsV2Store, DocumentLayoutStore } from "@cosmora/db";
import { registerDocumentImageRoutes } from "./documents-v2-image-routes.js";
import type { DocumentImageStore } from "@cosmora/db";
import type { MediaService } from "./media/media-service.js";
import { registerDocumentsV2EvidenceRoutes } from "./documents-v2-evidence-routes.js";
import { registerDocumentEditorRoutes } from "./documents-v2-editor-routes.js";
import { registerDocumentGenerationRoutes } from "./documents-v2-generation-routes.js";
import type { DocumentsV2GenerationService } from "./documents-v2-generation-service.js";
import type { DocumentsV2Worker } from "./documents-v2-worker.js";
import { readDocumentExtractionPage } from "./documents-v2-extraction.js";

export type DocumentsV2RouteDependencies = {
  sources: DocumentSourceStore;
  pages: DocumentPageStore;
  worker?: DocumentsV2Worker;
  templates?: DocumentTemplateStore;
  documents?: DocumentsV2Store;
  layouts?: DocumentLayoutStore;
  generation?: DocumentsV2GenerationService;
  images?: DocumentImageStore;
};
const chunkMime = "application/vnd.kosmora.document-chunk";
const publicFileLimit = 20_000_000;
const logicalTextLimit = 2_000_000;
const sourceId = Type.String({ pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" });
const projectId = Type.String({ minLength: 1, maxLength: 120 });
const projectParams = Type.Object({ projectId });
const sourceParams = Type.Object({ projectId, sourceId });
type Project = { projectId: string };
type Source = Project & { sourceId: string };
type Begin = { id: string; name: string; bytes: number; sha256: string };
const sha = Type.String({ pattern: "^[a-f0-9]{64}$" });
const base = "/api/v1/projects/:projectId/documents-v2/sources";

export function registerDocumentsV2Routes(
  app: FastifyInstance,
  {
    sources,
    pages,
    worker,
    templates,
    documents,
    layouts,
    generation,
    images
  }: DocumentsV2RouteDependencies,
  identityFor: (request: FastifyRequest) => IdentityContext,
  media?: Pick<MediaService, "asset">
): void {
  if (templates && documents)
    registerDocumentTemplateRoutes(app, templates, documents, identityFor);
  if (documents) {
    registerDocumentGenerationRoutes(app, documents, generation, identityFor, pages);
    registerDocumentEditorRoutes(app, documents, identityFor, images);
    if (images) registerDocumentImageRoutes(app, images, identityFor, media);
  }
  registerDocumentsV2EvidenceRoutes(app, sources, pages, documents, identityFor);
  // Separate media type: does not replace the legacy library's octet-stream parser.
  app.addContentTypeParser(
    chunkMime,
    { parseAs: "buffer", bodyLimit: DOCUMENT_SOURCE_LIMITS.chunkBytes },
    (_req, body, done) => done(null, body)
  );
  const scope = (request: FastifyRequest<{ Params: Project }>) => ({
    project_id: request.params.projectId,
    owner_id: identityFor(request).owner_id
  });
  const errors = (reply: FastifyReply, error: unknown) => {
    if (!(error instanceof DocumentSourceError)) throw error;
    const status = {
      NOT_FOUND: 404,
      CONFLICT: 409,
      INVALID_FILE: 400,
      LIMIT: 413,
      OWNER_DATA_FENCED: 423,
      CORRUPT: 500
    }[error.code];
    return reply.code(status).send({ error: { code: error.code } });
  };
  app.post<{ Params: Project; Body: Begin }>(
    base,
    {
      bodyLimit: 4096,
      schema: {
        params: projectParams,
        body: Type.Object(
          {
            id: sourceId,
            name: Type.String({ minLength: 1, maxLength: 185 }),
            bytes: Type.Integer({ minimum: 1, maximum: publicFileLimit }),
            sha256: sha
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return reply.code(201).send(sources.begin(scope(request), request.body));
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.get<{ Params: Source }>(
    base + "/:sourceId",
    { schema: { params: sourceParams } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return sources.get(scope(request), request.params.sourceId);
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.put<{ Params: Source & { offset: number }; Body: Buffer }>(
    base + "/:sourceId/chunks/:offset",
    {
      bodyLimit: DOCUMENT_SOURCE_LIMITS.chunkBytes,
      schema: {
        params: Type.Object({
          projectId,
          sourceId,
          offset: Type.Integer({ minimum: 0, maximum: publicFileLimit })
        })
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const digest = request.headers["x-kosmora-chunk-sha256"];
        if (
          !Buffer.isBuffer(request.body) ||
          typeof digest !== "string" ||
          request.headers["content-type"] !== chunkMime
        )
          return reply.code(415).send({ error: { code: "INVALID_CHUNK" } });
        return sources.append(
          scope(request),
          request.params.sourceId,
          request.params.offset,
          request.body,
          digest
        );
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.post<{ Params: Source }>(
    base + "/:sourceId/seal",
    { schema: { params: sourceParams }, bodyLimit: 1024 },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return sources.seal(scope(request), request.params.sourceId);
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.delete<{ Params: Source }>(
    base + "/:sourceId/upload",
    { schema: { params: sourceParams } },
    (request, reply) => {
      try {
        sources.cancel(scope(request), request.params.sourceId);
        return reply.code(204).send();
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.get<{ Params: Source }>(
    base + "/:sourceId/download",
    { schema: { params: sourceParams } },
    (request, reply) => {
      try {
        const owner = scope(request);
        const id = request.params.sourceId;
        const source = sources.get(owner, id);
        const iterator = sources.original(owner, id);
        // The first next() verifies all stored original bytes before response headers.
        const first = iterator.next();
        function* chunks() {
          try {
            if (!first.done) yield first.value;
            yield* iterator;
          } finally {
            iterator.return?.();
          }
        }
        return reply
          .header("Cache-Control", "private, no-store")
          .header("X-Content-Type-Options", "nosniff")
          .header(
            "Content-Disposition",
            "attachment; filename=\"document\"; filename*=UTF-8''" + encodeURIComponent(source.name)
          )
          .header("Content-Length", String(source.bytes))
          .type("application/octet-stream")
          .send(Readable.from(chunks()));
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.post<{ Params: Source }>(
    base + "/:sourceId/extract",
    { schema: { params: sourceParams }, bodyLimit: 1024 },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = scope(request);
        const id = request.params.sourceId;
        const source = sources.get(owner, id);
        if (!source.sealed) throw new DocumentSourceError("CONFLICT");
        // Do not execute PDF or Office subprocesses on the API host.
        if (source.format !== "txt" && source.format !== "csv") {
          if (!worker)
            return reply.code(503).send({ error: { code: "ISOLATED_READER_UNAVAILABLE" } });
          return reply.code(202).send(worker.enqueue(owner, id));
        }
        if (source.bytes > logicalTextLimit) throw new DocumentSourceError("LIMIT");
        const data = Buffer.concat([...sources.original(owner, id)]);
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
        const binding = pages.begin(owner, {
          source_id: id,
          original_sha256: source.sha256,
          total_pages: 1,
          reader_version: "utf8-api-v1:" + source.format
        });
        pages.put(owner, binding, { page: 1, state: "text", text });
        return { unit: "logical_text", coverage: pages.coverage(owner, id) };
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.get<{ Params: Source }>(
    base + "/:sourceId/job",
    { schema: { params: sourceParams } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!worker) return reply.code(503).send({ error: { code: "ISOLATED_READER_UNAVAILABLE" } });
      try {
        return (
          worker.get(scope(request), request.params.sourceId) ??
          reply.code(404).send({ error: { code: "NOT_FOUND" } })
        );
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.delete<{ Params: Source }>(
    base + "/:sourceId/job",
    { schema: { params: sourceParams } },
    (request, reply) => {
      if (!worker) return reply.code(503).send({ error: { code: "ISOLATED_READER_UNAVAILABLE" } });
      try {
        return worker.cancel(scope(request), request.params.sourceId);
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.get<{ Params: Source }>(
    base + "/:sourceId/layout",
    { schema: { params: sourceParams } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      if (!layouts) return reply.code(503).send({ error: { code: "LAYOUT_UNAVAILABLE" } });
      try {
        return { result: layouts.get(scope(request), request.params.sourceId) };
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.get<{ Params: Source }>(
    base + "/:sourceId/coverage",
    { schema: { params: sourceParams } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return pages.coverage(scope(request), request.params.sourceId);
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.get<{ Params: Source & { page: number } }>(
    base + "/:sourceId/pages/:page",
    {
      schema: {
        params: Type.Object({
          projectId,
          sourceId,
          page: Type.Integer({ minimum: 1, maximum: 10000 })
        })
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const result = readDocumentExtractionPage(
          pages,
          scope(request),
          request.params.sourceId,
          request.params.page
        );
        return result ?? reply.code(404).send({ error: { code: "PAGE_PENDING" } });
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
}
