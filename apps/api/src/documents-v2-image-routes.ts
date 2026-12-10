import { Type } from "typebox";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import {
  DOCUMENT_IMAGE_MAX_BYTES,
  DocumentsV2StorageError,
  type DocumentImageStore
} from "@cosmora/db";
import { sniffMediaBinary, verifiedImageDimensions } from "@cosmora/model-gateway";
import type { MediaService } from "./media/media-service.js";

type Params = { projectId: string; documentId: string };
type Asset = Params & { assetId: string };
const uuid = Type.String({ pattern: "^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$" });
const params = { projectId: Type.String({ minLength: 1, maxLength: 120 }), documentId: uuid };
const base = "/api/v1/projects/:projectId/documents-v2/documents/:documentId/images";
const mime = "application/vnd.kosmora.document-image";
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
  throw cause;
}
export function verifyDocumentImage(data: Uint8Array) {
  if (data.length > DOCUMENT_IMAGE_MAX_BYTES) throw new DocumentsV2StorageError("LIMIT");
  const sniff = sniffMediaBinary(data);
  if (
    !sniff ||
    (sniff.mime !== "image/png" && sniff.mime !== "image/jpeg" && sniff.mime !== "image/webp")
  )
    throw new DocumentsV2StorageError("INVALID_DOCUMENT");
  const size = verifiedImageDimensions(data, sniff.mime);
  if (!size) throw new DocumentsV2StorageError("INVALID_DOCUMENT");
  return { mime: sniff.mime, ...size, data };
}
export function registerDocumentImageRoutes(
  app: FastifyInstance,
  images: DocumentImageStore,
  identityFor: (request: FastifyRequest) => IdentityContext,
  media?: Pick<MediaService, "asset">
) {
  const scope = (request: FastifyRequest<{ Params: Params }>) => ({
    project_id: request.params.projectId,
    owner_id: identityFor(request).owner_id
  });
  app.addContentTypeParser(
    mime,
    { parseAs: "buffer", bodyLimit: DOCUMENT_IMAGE_MAX_BYTES },
    (_request, body, done) => done(null, body)
  );
  app.post<{ Params: Params; Body: Buffer }>(
    base,
    { bodyLimit: DOCUMENT_IMAGE_MAX_BYTES, schema: { params: Type.Object(params) } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        if (req.headers["content-type"] !== mime || !Buffer.isBuffer(req.body))
          throw new DocumentsV2StorageError("INVALID_DOCUMENT");
        return reply
          .code(201)
          .send(images.put(scope(req), req.params.documentId, verifyDocumentImage(req.body)));
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.post<{ Params: Params; Body: { media_id: string } }>(
    base + "/from-media",
    {
      bodyLimit: 1024,
      schema: {
        params: Type.Object(params),
        body: Type.Object({ media_id: uuid }, { additionalProperties: false })
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = scope(req);
        const asset = media?.asset(req.body.media_id, owner.owner_id);
        if (!asset) throw new DocumentsV2StorageError("NOT_FOUND");
        return reply
          .code(201)
          .send(images.put(owner, req.params.documentId, verifyDocumentImage(asset.bytes)));
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
  app.get<{ Params: Asset }>(
    base + "/:assetId",
    { schema: { params: Type.Object({ ...params, assetId: uuid }) } },
    (req, reply) => {
      reply
        .header("Cache-Control", "private, no-store")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cross-Origin-Resource-Policy", "same-origin")
        .header("Content-Security-Policy", "default-src 'none'; sandbox");
      try {
        const { asset, data } = images.read(scope(req), req.params.documentId, req.params.assetId);
        return reply.type(asset.mime).send(data);
      } catch (cause) {
        return error(reply, cause);
      }
    }
  );
}
