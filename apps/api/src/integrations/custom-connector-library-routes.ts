import type { CustomConnectorCatalog } from "./custom-connector-catalog.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import type { CustomConnectorStore } from "./custom-connector-store.js";
import { prepareCatalogSubmission } from "./custom-connector-publication.js";
import { planCustomConnectorRequest } from "./custom-connector-request.js";
import {
  exportCustomConnectorPackage,
  previewCustomConnectorPackage
} from "./custom-connector-package.js";

const id = Type.String({ pattern: "^[A-Za-z][A-Za-z0-9_-]{0,63}$" });
const project = Type.String({ minLength: 1, maxLength: 128 });
const revision = Type.Integer({ minimum: 1, maximum: 16 });
const base = "/api/v1/projects/:projectId/integrations/custom";
const sendError = (reply: FastifyReply, error: unknown) => {
  const code = error instanceof Error ? error.message : "";
  const safe = /^CUSTOM_[A-Z0-9_]+$/u.test(code) ? code : "CUSTOM_REQUEST_FAILED";
  const status =
    safe === "CUSTOM_CONNECTOR_NOT_FOUND" || safe === "CUSTOM_PROJECT_NOT_FOUND"
      ? 404
      : safe === "CUSTOM_REVISION_CONFLICT" ||
          safe === "CUSTOM_DRAFT_CHANGED" ||
          safe === "CUSTOM_OWNER_FENCED" ||
          safe === "CUSTOM_LIBRARY_LIMIT"
        ? 409
        : safe === "CUSTOM_REVISION_INTEGRITY_FAILED" || safe === "CUSTOM_REQUEST_FAILED"
          ? 503
          : 400;
  return reply.code(status).send({ error: { code: safe } });
};

export function registerCustomConnectorLibraryRoutes(
  app: FastifyInstance,
  dependencies: Pick<McpRouteDependencies, "origin" | "identityFor" | "ownerActive" | "projects">,
  store: CustomConnectorStore,
  catalog?: CustomConnectorCatalog
) {
  const origin = new URL(dependencies.origin).origin;
  const scope = (
    request: FastifyRequest,
    reply: FastifyReply,
    projectId: string,
    mutate: boolean
  ) => {
    reply.header("Cache-Control", "private, no-store");
    if (mutate && request.headers.origin !== origin) {
      reply.code(403).send({ error: { code: "CUSTOM_ORIGIN_DENIED" } });
      return null;
    }
    const identity = dependencies.identityFor(request);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      !dependencies.ownerActive(identity.owner_id) ||
      !dependencies.projects?.getProject(projectId, identity.owner_id)
    ) {
      reply.code(404).send({ error: { code: "PROJECT_NOT_FOUND" } });
      return null;
    }
    return { ownerId: identity.owner_id, projectId };
  };
  type ProjectParams = { projectId: string };
  type ConnectorParams = ProjectParams & { connectorId: string };
  const params = Type.Object({ projectId: project, connectorId: id });
  const catalogPath = "/api/v1/projects/:projectId/integrations/custom-catalog";
  app.get<{ Params: ProjectParams }>(
    catalogPath,
    { schema: { params: Type.Object({ projectId: project }) } },
    (request, reply) => {
      if (!scope(request, reply, request.params.projectId, false)) return;
      return catalog?.list() ?? { available: false, items: [], execution_enabled: false };
    }
  );
  app.post<{
    Params: ProjectParams;
    Body: { id: string; version: number; catalog_sha256: string; package_sha256: string };
  }>(
    catalogPath + "/preview",
    {
      bodyLimit: 1024,
      schema: {
        params: Type.Object({ projectId: project }),
        body: Type.Object(
          {
            id: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,47}$" }),
            version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
            catalog_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            package_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      if (!scope(request, reply, request.params.projectId, true)) return;
      if (!catalog) return reply.code(503).send({ error: { code: "CUSTOM_CATALOG_UNAVAILABLE" } });
      try {
        const input = request.body;
        return catalog.preview(input.id, input.version, input.catalog_sha256, input.package_sha256);
      } catch {
        return reply.code(409).send({ error: { code: "CUSTOM_CATALOG_CHANGED" } });
      }
    }
  );

  app.get<{ Params: ProjectParams }>(
    base,
    { schema: { params: Type.Object({ projectId: project }) } },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, false);
      if (!owned) return;
      try {
        return { items: store.list(owned) };
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.get<{ Params: ConnectorParams; Querystring: { revision?: number } }>(
    base + "/:connectorId",
    {
      schema: {
        params,
        querystring: Type.Object(
          { revision: Type.Optional(revision) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, false);
      if (!owned) return;
      try {
        return store.read(owned, request.params.connectorId, request.query.revision);
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.get<{ Params: ConnectorParams }>(
    base + "/:connectorId/history",
    { schema: { params } },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, false);
      if (!owned) return;
      try {
        return { items: store.history(owned, request.params.connectorId) };
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.get<{ Params: ConnectorParams; Querystring: { revision?: number } }>(
    base + "/:connectorId/export",
    {
      schema: {
        params,
        querystring: Type.Object(
          { revision: Type.Optional(revision) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, false);
      if (!owned) return;
      try {
        const saved = store.read(owned, request.params.connectorId, request.query.revision);
        return {
          format: "kosmora.custom-connector-export.v1",
          draft: saved.draft,
          source_document_required_for_reimport: true,
          executable: false
        };
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.get<{ Params: ConnectorParams; Querystring: { revision?: number } }>(
    base + "/:connectorId/portable",
    {
      schema: {
        params,
        querystring: Type.Object(
          { revision: Type.Optional(revision) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, false);
      if (!owned) return;
      try {
        return exportCustomConnectorPackage(
          store.read(owned, request.params.connectorId, request.query.revision).draft
        );
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.post<{
    Params: ConnectorParams;
    Body: {
      revision: number;
      draft_sha256: string;
      id: string;
      version: number;
      title: string;
      summary: string;
      public_description_confirmed: boolean;
    };
  }>(
    base + "/:connectorId/publication-preview",
    {
      bodyLimit: 8192,
      schema: {
        params,
        body: Type.Object(
          {
            revision,
            draft_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            id: Type.String({ pattern: "^[a-z][a-z0-9_-]{0,47}$" }),
            version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
            title: Type.String({ minLength: 1, maxLength: 100 }),
            summary: Type.String({ maxLength: 500 }),
            public_description_confirmed: Type.Literal(true)
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, true);
      if (!owned) return;
      if (
        dependencies.identityFor(request).assurance !== "multi_factor" ||
        request.headers["x-kosmora-integration-consent"] !== "explicit"
      )
        return reply.code(403).send({ error: { code: "CUSTOM_MFA_AND_CONSENT_REQUIRED" } });
      try {
        return prepareCatalogSubmission(store, owned, request.params.connectorId, request.body);
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.post<{ Params: ProjectParams; Body: { package_json: string } }>(
    base + "/portable-preview",
    {
      bodyLimit: 3_200_000,
      schema: {
        params: Type.Object({ projectId: project }),
        body: Type.Object(
          { package_json: Type.String({ minLength: 1, maxLength: 512_000 }) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, true);
      if (!owned) return;
      try {
        return previewCustomConnectorPackage(request.body.package_json);
      } catch (error) {
        if (error instanceof SyntaxError) return sendError(reply, Error("CUSTOM_PACKAGE_INVALID"));
        return sendError(reply, error);
      }
    }
  );

  app.post<{
    Params: ConnectorParams;
    Body: { expected_revision: number; operation_id: string; arguments: unknown };
  }>(
    base + "/:connectorId/plan",
    {
      bodyLimit: 80_000,
      schema: {
        params,
        body: Type.Object(
          {
            expected_revision: revision,
            operation_id: Type.String({ pattern: "^op_[a-f0-9]{24}$" }),
            arguments: Type.Unknown()
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, true);
      if (!owned) return;
      try {
        const saved = store.read(owned, request.params.connectorId);
        if (saved.revision !== request.body.expected_revision)
          throw Error("CUSTOM_REVISION_CONFLICT");
        if (saved.state !== "draft") throw Error("CUSTOM_CONNECTOR_REVOKED");
        return {
          revision: saved.revision,
          draft_sha256: saved.draft.draft_sha256,
          request: planCustomConnectorRequest(
            saved.draft,
            request.body.operation_id,
            request.body.arguments
          ),
          network_dispatched: false,
          execution_enabled: false
        };
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.put<{
    Params: ConnectorParams;
    Body: {
      expected_revision: number;
      reviewed_draft_sha256: string;
      base_url: string;
      document: string;
    };
  }>(
    base + "/:connectorId",
    {
      bodyLimit: 1_600_000,
      schema: {
        params,
        body: Type.Object(
          {
            expected_revision: Type.Integer({ minimum: 0, maximum: 16 }),
            reviewed_draft_sha256: Type.String({ pattern: "^[a-f0-9]{64}$" }),
            base_url: Type.String({ minLength: 1, maxLength: 512 }),
            document: Type.String({ minLength: 1, maxLength: 256_000 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, true);
      if (!owned) return;
      try {
        return store.save(
          owned,
          {
            connectorId: request.params.connectorId,
            baseUrl: request.body.base_url,
            document: request.body.document
          },
          request.body.expected_revision,
          request.body.reviewed_draft_sha256
        );
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );

  app.post<{ Params: ConnectorParams; Body: { expected_revision: number } }>(
    base + "/:connectorId/revoke",
    {
      bodyLimit: 1024,
      schema: {
        params,
        body: Type.Object({ expected_revision: revision }, { additionalProperties: false })
      }
    },
    (request, reply) => {
      const owned = scope(request, reply, request.params.projectId, true);
      if (!owned) return;
      try {
        return store.revoke(owned, request.params.connectorId, request.body.expected_revision);
      } catch (error) {
        return sendError(reply, error);
      }
    }
  );
}
