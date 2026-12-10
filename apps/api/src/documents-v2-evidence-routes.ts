import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { Value } from "typebox/value";
import {
  DocumentsV2AnchorSchema,
  type DocumentsV2Anchor,
  type IdentityContext
} from "@cosmora/contracts";
import { anchorIngestionFragment, textBoundary, verifyDocumentsV2Anchor } from "@cosmora/core";
import {
  DocumentSourceError,
  DocumentsV2StorageError,
  type DocumentSourceStore,
  type DocumentPageStore,
  type DocumentsV2Store,
  type DocumentSourceScope
} from "@cosmora/db";
import { readDocumentExtractionPage } from "./documents-v2-extraction.js";

type Cursor = { page: number; fragment: number; offset: number };
type Search = { query: string; cursor: Cursor; page_limit: number };
type Hit = { anchor: DocumentsV2Anchor; extraction: "text" | "ocr"; context: string };
const MAX_HITS = 30,
  MAX_BYTES = 8_000_000;
export function searchDocumentSourceBatch(
  pages: DocumentPageStore,
  scope: DocumentSourceScope,
  id: string,
  input: Search
) {
  const extraction = pages.get(scope, id);
  const query = input.query;
  if (
    !query.trim() ||
    query.length > 300 ||
    !query.isWellFormed() ||
    query.includes(String.fromCharCode(0)) ||
    !Number.isSafeInteger(input.page_limit) ||
    input.page_limit < 1 ||
    input.page_limit > 25 ||
    !Number.isSafeInteger(input.cursor.page) ||
    input.cursor.page < 1 ||
    input.cursor.page > extraction.total_pages ||
    !Number.isSafeInteger(input.cursor.fragment) ||
    input.cursor.fragment < 0 ||
    !Number.isSafeInteger(input.cursor.offset) ||
    input.cursor.offset < 0
  )
    throw new DocumentSourceError("INVALID_FILE");
  const hits: Hit[] = [];
  const examined = { text: 0, ocr: 0, blank: 0, failed: 0, unreadable: 0, pending: 0 };
  let bytes = 0;
  let next: Cursor | null = null;
  const start = input.cursor.page;
  for (let page = start; page <= extraction.total_pages; page++) {
    if (page >= start + input.page_limit || bytes >= MAX_BYTES) {
      next = { page, fragment: 0, offset: 0 };
      break;
    }
    const current = readDocumentExtractionPage(pages, scope, id, page);
    const first = page === start ? input.cursor.fragment : 0;
    const initial = page === start ? input.cursor.offset : 0;
    if (!current) {
      if (first || initial) throw new DocumentSourceError("INVALID_FILE");
      examined.pending++;
      continue;
    }
    bytes += current.text_bytes;
    if (first > current.fragments.length || (first === current.fragments.length && initial))
      throw new DocumentSourceError("INVALID_FILE");
    for (let i = first; i < current.fragments.length; i++) {
      const fragment = current.fragments[i]!;
      let offset = i === first ? initial : 0;
      if (offset > fragment.text.length) throw new DocumentSourceError("INVALID_FILE");
      for (;;) {
        const at = fragment.text.indexOf(query, offset);
        if (at < 0) break;
        const end = at + query.length;
        offset = at + 1;
        if (!textBoundary(fragment.text, at) || !textBoundary(fragment.text, end)) continue;
        let left = Math.max(0, at - 100),
          right = Math.min(fragment.text.length, end + 100);
        if (!textBoundary(fragment.text, left)) left--;
        if (!textBoundary(fragment.text, right)) right++;
        hits.push({
          anchor: anchorIngestionFragment(fragment, at, end),
          extraction: fragment.extraction,
          context: fragment.text.slice(left, right)
        });
        if (hits.length >= MAX_HITS) {
          next = { page, fragment: i, offset };
          return {
            hits,
            examined,
            next,
            total_pages: extraction.total_pages,
            scope: "fragment_exact_case_sensitive"
          };
        }
      }
    }
    examined[current.state]++;
  }
  return {
    hits,
    examined,
    next,
    total_pages: extraction.total_pages,
    scope: "fragment_exact_case_sensitive"
  };
}
export function verifySourceAnchor(
  pages: DocumentPageStore,
  scope: DocumentSourceScope,
  anchor: DocumentsV2Anchor
) {
  if (anchor.page === null || anchor.source_revision !== 1)
    return { verified: false, extraction: null };
  try {
    const page = readDocumentExtractionPage(pages, scope, anchor.source_id, anchor.page);
    const fragment = page?.fragments.find((value) => value.fragment_id === anchor.fragment_id);
    const verified = Boolean(
      fragment &&
      verifyDocumentsV2Anchor(anchor, fragment) &&
      textBoundary(fragment.text, anchor.start_utf16) &&
      textBoundary(fragment.text, anchor.end_utf16)
    );
    return { verified, extraction: verified ? fragment!.extraction : null };
  } catch (cause) {
    if (
      cause instanceof DocumentSourceError &&
      (cause.code === "NOT_FOUND" || cause.code === "INVALID_FILE")
    )
      return { verified: false, extraction: null };
    throw cause;
  }
}
const uuid = Type.String({ pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" });
const projectId = Type.String({ minLength: 1, maxLength: 120 });
const sourceParams = Type.Object({ projectId, sourceId: uuid });
const docParams = Type.Object({ projectId, documentId: uuid });
const base = "/api/v1/projects/:projectId/documents-v2";
const revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const blockId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" });
type Project = { projectId: string };
type Source = Project & { sourceId: string };
type Doc = Project & { documentId: string };
const attach = Type.Object(
  {
    revision,
    block_id: blockId,
    anchor: DocumentsV2AnchorSchema,
    approved: Type.Literal(true),
    acknowledge_ocr: Type.Boolean()
  },
  { additionalProperties: false }
);
function error(reply: FastifyReply, cause: unknown) {
  if (cause instanceof DocumentSourceError || cause instanceof DocumentsV2StorageError) {
    const status =
      cause.code === "NOT_FOUND"
        ? 404
        : cause.code === "CONFLICT"
          ? 409
          : cause.code === "LIMIT"
            ? 413
            : cause.code === "OWNER_DATA_FENCED"
              ? 423
              : cause.code === "CORRUPT"
                ? 500
                : 400;
    return reply.code(status).send({ error: { code: cause.code } });
  }
  throw cause;
}
export function registerDocumentsV2EvidenceRoutes(
  app: FastifyInstance,
  sources: DocumentSourceStore,
  pages: DocumentPageStore,
  documents: DocumentsV2Store | undefined,
  identityFor: (req: FastifyRequest) => IdentityContext
) {
  const scope = (req: FastifyRequest<{ Params: Project }>) => ({
    project_id: req.params.projectId,
    owner_id: identityFor(req).owner_id
  });
  app.get<{ Params: Project }>(
    base + "/sources",
    { schema: { params: Type.Object({ projectId }) } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return { sources: sources.list(scope(req)) };
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.post<{ Params: Source; Body: Search }>(
    base + "/sources/:sourceId/search",
    {
      bodyLimit: 4096,
      schema: {
        params: sourceParams,
        body: Type.Object(
          {
            query: Type.String({ minLength: 1, maxLength: 300 }),
            cursor: Type.Object(
              {
                page: Type.Integer({ minimum: 1, maximum: 10000 }),
                fragment: Type.Integer({ minimum: 0, maximum: 1000 }),
                offset: Type.Integer({ minimum: 0, maximum: 4000 })
              },
              { additionalProperties: false }
            ),
            page_limit: Type.Integer({ minimum: 1, maximum: 25 })
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return searchDocumentSourceBatch(pages, scope(req), req.params.sourceId, req.body);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  if (!documents) return;
  app.post<{ Params: Doc; Body: unknown }>(
    base + "/documents/:documentId/citations",
    { bodyLimit: 64000, schema: { params: docParams } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        if (!Value.Check(attach, req.body)) throw new DocumentsV2StorageError("INVALID_DOCUMENT");
        const owner = scope(req),
          doc = documents.get(owner, req.params.documentId),
          input = req.body;
        if (doc.revision !== input.revision) throw new DocumentsV2StorageError("CONFLICT");
        if (
          !doc.blocks.some(
            (block) =>
              block.id === input.block_id &&
              (block.kind === "paragraph" || block.kind === "heading")
          ) ||
          doc.citations.length >= 1000
        )
          throw new DocumentsV2StorageError("INVALID_DOCUMENT");
        const check = verifySourceAnchor(pages, owner, input.anchor);
        if (!check.verified || (check.extraction === "ocr" && !input.acknowledge_ocr))
          throw new DocumentsV2StorageError("CONFLICT");
        if (
          doc.citations.some(
            (citation) =>
              citation.block_id === input.block_id &&
              citation.anchor.source_id === input.anchor.source_id &&
              citation.anchor.fragment_id === input.anchor.fragment_id &&
              citation.anchor.start_utf16 === input.anchor.start_utf16 &&
              citation.anchor.end_utf16 === input.anchor.end_utf16
          )
        )
          throw new DocumentsV2StorageError("CONFLICT");
        return documents.save(owner, doc.id, doc.revision, {
          ...doc,
          citations: [
            ...doc.citations,
            { id: randomUUID(), block_id: input.block_id, anchor: input.anchor }
          ]
        });
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.delete<{
    Params: Doc & { citationId: string };
    Querystring: { revision: number; approved: true };
  }>(
    base + "/documents/:documentId/citations/:citationId",
    {
      schema: {
        params: Type.Object({ projectId, documentId: uuid, citationId: uuid }),
        querystring: Type.Object(
          { revision, approved: Type.Literal(true) },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = scope(req),
          doc = documents.get(owner, req.params.documentId);
        if (doc.revision !== req.query.revision) throw new DocumentsV2StorageError("CONFLICT");
        if (!doc.citations.some((c) => c.id === req.params.citationId))
          throw new DocumentsV2StorageError("NOT_FOUND");
        return documents.save(owner, doc.id, doc.revision, {
          ...doc,
          citations: doc.citations.filter((c) => c.id !== req.params.citationId)
        });
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.get<{ Params: Doc; Querystring: { revision: number; offset: number } }>(
    base + "/documents/:documentId/citations/verify",
    {
      schema: {
        params: docParams,
        querystring: Type.Object(
          { revision, offset: Type.Integer({ minimum: 0, maximum: 100000 }) },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = scope(req),
          doc = documents.get(owner, req.params.documentId, req.query.revision);
        const offset = req.query.offset;
        // Five anchors per call bounds the number of hash-checked page reads.
        const checks = doc.citations
          .slice(offset, offset + 5)
          .map((citation) => ({
            id: citation.id,
            ...verifySourceAnchor(pages, owner, citation.anchor)
          }));
        return {
          revision: doc.revision,
          checks,
          total: doc.citations.length,
          next: offset + checks.length < doc.citations.length ? offset + checks.length : null
        };
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
}
