import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import {
  DocumentTemplateInputSchema,
  type DocumentTemplateInput,
  type IdentityContext
} from "@cosmora/contracts";
import {
  DocumentSourceError,
  DocumentsV2StorageError,
  type DocumentTemplateStore,
  type DocumentsV2Store
} from "@cosmora/db";
import {
  listDocumentTemplates,
  instantiateDocumentTemplate,
  instantiateCustomDocumentTemplate
} from "@cosmora/core";

type Project = { projectId: string };
type Template = Project & { templateId: string };
type Create = {
  template_id: string;
  template_revision: number;
  title: string;
  formatting_locked?: boolean;
};
const projectId = Type.String({ minLength: 1, maxLength: 120 });
const templateId = Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" });
const revision = Type.Integer({ minimum: 1, maximum: 100 });
const base = "/api/v1/projects/:projectId/documents-v2";

export function registerDocumentTemplateRoutes(
  app: FastifyInstance,
  templates: DocumentTemplateStore,
  documents: DocumentsV2Store,
  identityFor: (request: FastifyRequest) => IdentityContext
) {
  const scope = (req: FastifyRequest<{ Params: Project }>) => ({
    project_id: req.params.projectId,
    owner_id: identityFor(req).owner_id
  });
  const errors = (reply: FastifyReply, error: unknown) => {
    if (error instanceof DocumentSourceError || error instanceof DocumentsV2StorageError) {
      const status =
        error.code === "NOT_FOUND"
          ? 404
          : error.code === "CONFLICT"
            ? 409
            : error.code === "LIMIT"
              ? 413
              : error.code === "OWNER_DATA_FENCED"
                ? 423
                : error.code === "CORRUPT"
                  ? 500
                  : 400;
      return reply.code(status).send({ error: { code: error.code } });
    }
    if (
      error instanceof Error &&
      [
        "DOCUMENT_TEMPLATE_NOT_FOUND",
        "INVALID_DOCUMENT_TITLE",
        "INVALID_DOCUMENT_TEMPLATE"
      ].includes(error.message)
    )
      return reply.code(400).send({ error: { code: error.message } });
    throw error;
  };
  app.get<{ Params: Project }>(
    base + "/templates",
    { schema: { params: Type.Object({ projectId }) } },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return { built_in: listDocumentTemplates(), custom: templates.list(scope(req)) };
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.post<{ Params: Project; Body: DocumentTemplateInput }>(
    base + "/templates",
    {
      bodyLimit: 64000,
      schema: { params: Type.Object({ projectId }), body: DocumentTemplateInputSchema }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return reply.code(201).send(templates.save(scope(req), req.body));
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.put<{
    Params: Template;
    Body: { expected_revision: number; template: DocumentTemplateInput };
  }>(
    base + "/templates/:templateId",
    {
      bodyLimit: 66000,
      schema: {
        params: Type.Object({ projectId, templateId }),
        body: Type.Object(
          { expected_revision: revision, template: DocumentTemplateInputSchema },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        return templates.save(scope(req), req.body.template, {
          id: req.params.templateId,
          revision: req.body.expected_revision
        });
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
  app.post<{ Params: Project; Body: Create }>(
    base + "/documents",
    {
      bodyLimit: 4096,
      schema: {
        params: Type.Object({ projectId }),
        body: Type.Object(
          {
            template_id: templateId,
            template_revision: revision,
            title: Type.String({ minLength: 1, maxLength: 500 }),
            formatting_locked: Type.Optional(Type.Boolean())
          },
          { additionalProperties: false }
        )
      }
    },
    (req, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const owner = scope(req);
        const builtIn = listDocumentTemplates().some((t) => t.id === req.body.template_id);
        const draft = builtIn
          ? instantiateDocumentTemplate(req.body)
          : instantiateCustomDocumentTemplate(
              templates.get(owner, req.body.template_id, req.body.template_revision),
              req.body.title,
              req.body.formatting_locked
            );
        return reply.code(201).send(documents.create(owner, draft));
      } catch (error) {
        return errors(reply, error);
      }
    }
  );
}
