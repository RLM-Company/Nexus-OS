import { createHash } from "node:crypto";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { compareSupplierOffers, type SupplierComparisonInput } from "@cosmora/core";
import {
  CreateSupplierWorkHandoffSchema,
  EntityIdSchema,
  type CreateSupplierWorkHandoff,
  type IdentityContext,
  type SupplierWorkHandoff
} from "@cosmora/contracts";
import {
  ManagerWorkConflict,
  type DocumentLibraryStore,
  type DocumentAnswerStore,
  type GeneralChatStore,
  type ManagerWorkStore,
  type ProjectStore
} from "@cosmora/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { parseSupplierWorkPart } from "./supplier-work-input.js";
import { extractSupplierOffice } from "./supplier-office-input.js";
import { applySupplierPdfConditions, readSupplierPdfEvidence } from "./supplier-pdf-evidence.js";

import { attachSupplierDocumentRun } from "./supplier-document-run.js";

export function registerSupplierWorkHandoff({
  app,
  store,
  projects,
  chats,
  library,
  answers,
  excludedDocuments,
  identityFor
}: {
  app: FastifyInstance;
  store: ManagerWorkStore;
  projects: ProjectStore;
  chats: GeneralChatStore;
  library?: DocumentLibraryStore;
  answers?: DocumentAnswerStore;
  excludedDocuments?: (projectId: string, ownerId: string) => readonly string[];
  identityFor: (request: FastifyRequest) => IdentityContext;
}): void {
  app.post<{ Params: { projectId: string }; Body: CreateSupplierWorkHandoff }>(
    "/api/v1/projects/:projectId/work/supplier-handoff",
    {
      bodyLimit: 12 * 1024 * 1024,
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: Type.Object({ projectId: EntityIdSchema }),
        body: CreateSupplierWorkHandoffSchema
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const { owner_id: owner, actor_id: actor } = identityFor(request);
      const { projectId } = request.params;
      const selection = request.body;
      const project = projects.getProject(projectId, owner);
      const chat = chats.getChat(selection.chat_id, owner);
      if (!project || !chat || chat.mode !== "kosmora" || chat.confidential)
        return reply.code(404).send({ error: "SUPPLIER_SOURCE_NOT_FOUND" });
      if (chat.project_id && chat.project_id !== projectId)
        return reply.code(404).send({ error: "SUPPLIER_SOURCE_NOT_FOUND" });
      const message = chats.getMessage(chat.id, selection.message_id, owner);
      if (message?.role !== "user" || message.status !== "completed")
        return reply.code(404).send({ error: "SUPPLIER_SOURCE_NOT_FOUND" });

      const indexes = selection.attachment_indexes.slice().sort((a, b) => a - b);
      const documentInput = Boolean(
        selection.office_documents || selection.pdf_sources || selection.document_run
      );
      let goal: string;
      let documents: SupplierWorkHandoff["documents"];
      const inputs: SupplierWorkHandoff["inputs"] = [];
      try {
        if (indexes.length === 0 && !documentInput) {
          parseSupplierWorkPart(message.content);
          goal = message.content;
        } else {
          const requirements: SupplierComparisonInput["requirements"][number][] = [];
          let offers: SupplierComparisonInput["offers"][number][] = [];
          if (indexes.length === 0 && !selection.office_documents) {
            const part = parseSupplierWorkPart(message.content);
            requirements.push(...(part.requirements ?? []));
            offers.push(...(part.offers ?? []));
          }
          for (const index of indexes) {
            const file = message.attachments?.[index];
            if (!file || !("content" in file) || !/\.json$/i.test(file.name)) throw Error();
            const part = parseSupplierWorkPart(file.content);
            requirements.push(...(part.requirements ?? []));
            offers.push(...(part.offers ?? []));
            inputs.push({
              name: file.name,
              sha256: createHash("sha256").update(file.content).digest("hex")
            });
          }
          if (selection.office_documents) {
            const extracted = extractSupplierOffice(selection.office_documents);
            documents = extracted.documents;
            requirements.push(...extracted.requirements);
            offers.push(...extracted.offers);
          }
          const excluded = new Set(excludedDocuments?.(projectId, owner));
          if (selection.pdf_sources) {
            if (selection.pdf_sources.some((source) => excluded.has(source.file_id)))
              throw Error("SUPPLIER_DOCUMENT_NOT_FOUND");
            documents ??= { sources: [], fields: [] };
            offers = readSupplierPdfEvidence(
              library,
              projectId,
              owner,
              selection.pdf_sources,
              documents,
              offers
            );
          }
          if (selection.document_run) {
            documents ??= { sources: [], fields: [] };
            const conditions = attachSupplierDocumentRun({
              library,
              answers,
              projectId,
              ownerId: owner,
              reference: selection.document_run,
              excluded,
              documents
            });
            offers = applySupplierPdfConditions(conditions, documents, offers);
          }
          if (documents) {
            if (JSON.stringify(documents, null, 2).length > 45_000)
              throw Error("SUPPLIER_DOCUMENT_LIMIT");
            compareSupplierOffers({ requirements, offers });
          }
          goal = JSON.stringify({ requirements, offers });
        }
        if (goal.length > 8000 || !goal.trim()) throw Error();
      } catch (cause) {
        if (documentInput) {
          if (cause instanceof Error && cause.message === "SUPPLIER_DOCUMENT_NOT_FOUND")
            return reply.code(404).send({ error: "SUPPLIER_DOCUMENT_NOT_FOUND" });
          if (cause instanceof Error && cause.message === "SUPPLIER_DOCUMENT_STALE")
            return reply.code(409).send({ error: "SUPPLIER_DOCUMENT_STALE" });
          if (cause instanceof Error && cause.message === "SUPPLIER_DOCUMENT_LIMIT")
            return reply.code(413).send({ error: "SUPPLIER_DOCUMENT_LIMIT" });
          return reply.code(400).send({ error: "INVALID_SUPPLIER_DOCUMENT" });
        }
        return reply.code(400).send({ error: "INVALID_SUPPLIER_SOURCE" });
      }
      try {
        const result = store.create(
          projectId,
          owner,
          actor,
          {
            client_request_id: selection.client_request_id,
            goal,
            worker_role: "analyst",
            output_contract: { kind: "supplier_comparison" }
          },
          false,
          undefined,
          {
            chat_id: chat.id,
            message_id: message.id,
            message: message.content,
            attachment_indexes: indexes,
            materials_version: selection.materials_version,
            inputs,
            ...(documents ? { documents } : {})
          }
        );
        return result
          ? reply.code(201).send(result)
          : reply.code(409).send({ error: "PROJECT_INACTIVE" });
      } catch (cause) {
        if (cause instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: cause.message });
        throw cause;
      }
    }
  );
}
