import { Type } from "typebox";
import { Value } from "typebox/value";
import { DocumentsV2Schema, type DocumentsV2, type IdentityContext } from "@cosmora/contracts";
import { prepareManualDocumentEdit } from "@cosmora/core";
import {
  DocumentsV2StorageError,
  type DocumentsV2Store,
  type DocumentImageStore
} from "@cosmora/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

type Params = { projectId: string; documentId: string };
type Revision = Params & { revision: number };
const revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const params = {
  projectId: Type.String({ minLength: 1, maxLength: 120 }),
  documentId: Type.String({ pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" })
};
const base = "/api/v1/projects/:projectId/documents-v2/documents/:documentId";
function error(reply: FastifyReply, cause: unknown) {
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
  if (cause instanceof Error && /^DOCUMENT_EDIT_[A-Z_]+$/u.test(cause.message))
    return reply
      .code(cause.message === "DOCUMENT_EDIT_INVALID" ? 400 : 409)
      .send({ error: { code: cause.message } });
  throw cause;
}
export function registerDocumentEditorRoutes(
  app: FastifyInstance,
  documents: DocumentsV2Store,
  identityFor: (request: FastifyRequest) => IdentityContext,
  images?: DocumentImageStore
) {
  const scope = (req: FastifyRequest<{ Params: Params }>) => ({
    project_id: req.params.projectId,
    owner_id: identityFor(req).owner_id
  });
  const validate = (
    owner: ReturnType<typeof scope>,
    current: DocumentsV2,
    candidate: DocumentsV2
  ) => {
    const verified = new Set<string>();
    return prepareManualDocumentEdit(current, candidate, (assetId) => {
      if (!images) return false;
      if (!verified.has(assetId)) {
        images.get(owner, current.id, assetId);
        verified.add(assetId);
      }
      return true;
    });
  };
  const draftToken = Type.String({ pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" });
  app.get<{ Params: Params }>(
    base + "/draft",
    { schema: { params: Type.Object(params) } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return { draft: documents.readDraft(scope(req), req.params.documentId) };
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  const recoveryInput = Type.Object(
    { document: DocumentsV2Schema, expected_token: Type.Union([Type.Null(), draftToken]) },
    { additionalProperties: false }
  );
  app.put<{ Params: Params; Body: unknown }>(
    base + "/draft",
    { bodyLimit: 20_001_024, schema: { params: Type.Object(params) } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        if (!Value.Check(recoveryInput, req.body))
          throw new DocumentsV2StorageError("INVALID_DOCUMENT");
        const owner = scope(req),
          current = documents.get(owner, req.params.documentId);
        validate(owner, current, req.body.document);
        return documents.writeDraft(owner, current.id, req.body.document, req.body.expected_token);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.delete<{ Params: Params; Querystring: { token: string } }>(
    base + "/draft",
    {
      schema: {
        params: Type.Object(params),
        querystring: Type.Object({ token: draftToken }, { additionalProperties: false })
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        documents.discardDraft(scope(req), req.params.documentId, req.query.token);
        return { discarded: true };
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.put<{ Params: Params; Body: unknown }>(
    base,
    {
      bodyLimit: 20_000_000,
      schema: { params: Type.Object(params) }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = scope(req);
        const current = documents.get(owner, req.params.documentId);
        if (!Value.Check(DocumentsV2Schema, req.body))
          throw new DocumentsV2StorageError("INVALID_DOCUMENT");
        const draft = validate(owner, current, req.body);
        const token = req.headers["x-kosmora-draft-token"];
        if (
          token !== undefined &&
          (typeof token !== "string" ||
            !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(token))
        )
          throw new DocumentsV2StorageError("INVALID_DOCUMENT");
        return documents.save(owner, current.id, current.revision, draft, token);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.get<{ Params: Params }>(
    base + "/revisions",
    { schema: { params: Type.Object(params) } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return { revisions: documents.history(scope(req), req.params.documentId) };
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.get<{ Params: Revision }>(
    base + "/revisions/:revision",
    {
      schema: { params: Type.Object({ ...params, revision }) }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return documents.get(scope(req), req.params.documentId, req.params.revision);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.post<{
    Params: Params;
    Body: { expected_revision: number; target_revision: number; approved: true };
  }>(
    base + "/restore",
    {
      bodyLimit: 4096,
      schema: {
        params: Type.Object(params),
        body: Type.Object(
          {
            expected_revision: revision,
            target_revision: revision,
            approved: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = scope(req);
        const current = documents.get(owner, req.params.documentId);
        if (current.revision !== req.body.expected_revision)
          throw new DocumentsV2StorageError("CONFLICT");
        const target = documents.get(owner, current.id, req.body.target_revision);
        // Restore is explicit history recovery, but cannot silently unlock current formatting.
        if (
          current.formatting_locked &&
          (!target.formatting_locked ||
            JSON.stringify(current.page_layout) !== JSON.stringify(target.page_layout) ||
            JSON.stringify(current.default_style) !== JSON.stringify(target.default_style) ||
            JSON.stringify(current.styles) !== JSON.stringify(target.styles) ||
            JSON.stringify(current.page_chrome) !== JSON.stringify(target.page_chrome))
        )
          throw Error("DOCUMENT_EDIT_FORMAT_LOCKED");
        return documents.restore(owner, current.id, current.revision, target.revision);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
}
