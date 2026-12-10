import { createHash } from "node:crypto";
import type { GoogleDriveBundles } from "./cloud-storage/google-drive-bundles.js";
import { DriveStorageError } from "./cloud-storage/google-drive.js";
import { registerSupplierWorkHandoff } from "./supplier-work-handoff.js";
import { registerSupplierWorkDelivery } from "./supplier-work-delivery.js";
import { registerWorkSkillRoutes } from "./work-skill-routes.js";
import { registerWorkflowRoutes } from "./workflow-routes.js";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { registerWorkDagRoutes } from "./work-dag-routes.js";
import { registerProjectMemoryRoutes } from "./project-memory-routes.js";
import { registerWorkRuntimeRoutes } from "./work-runtime-routes.js";
import {
  CreateManagerWorkSchema,
  DriveWorkSourceRefSchema,
  EntityIdSchema,
  type DriveWorkSourceRef,
  type CreateManagerWork,
  type ManagerWork,
  type IdentityContext
} from "@cosmora/contracts";
import {
  ManagerWorkConflict,
  IdempotencyConflictError,
  type DocumentLibraryStore,
  type DocumentAnswerStore,
  type GeneralChatStore,
  type ManagerWorkStore,
  type ProjectStore,
  type ProjectMembershipStore
} from "@cosmora/db";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { ManagerWorkCoordinator } from "./manager-work-coordinator.js";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

export function registerManagerWorkRoutes(options: {
  app: FastifyInstance;
  store: ManagerWorkStore;
  chats?: GeneralChatStore;
  drive?: GoogleDriveBundles;
  library?: DocumentLibraryStore;
  answers?: DocumentAnswerStore;
  excludedDocuments?: (projectId: string, ownerId: string) => readonly string[];
  projects: ProjectStore;
  coordinator: ManagerWorkCoordinator;
  identityFor: (request: FastifyRequest) => IdentityContext;
  membership?: ProjectMembershipStore;
  nodeBudget?: { max_input_tokens: number; max_output_tokens: number };
}): void {
  const { app, store, projects, coordinator, identityFor } = options;
  registerWorkflowRoutes(options);
  registerWorkDagRoutes({
    app,
    projects,
    coordinator: coordinator.dag,
    identityFor,
    membership: options.membership
  });
  registerWorkSkillRoutes(app, store.skills, identityFor);
  registerProjectMemoryRoutes({ app, memory: store.memory, projects, identityFor });
  registerWorkRuntimeRoutes({ app, store, projects, identityFor });
  registerSupplierWorkDelivery(options);
  if (options.chats) registerSupplierWorkHandoff({ ...options, chats: options.chats });
  const base = "/api/v1/projects/:projectId/work";
  const params = Type.Object(
    {
      projectId: Type.String({ minLength: 1 }),
      id: Type.Optional(Type.String({ minLength: 1 })),
      name: Type.Optional(Type.String({ minLength: 1, maxLength: 100 }))
    },
    { additionalProperties: false }
  );
  const control = Type.Object(
    {
      version: Type.Integer({ minimum: 1 }),
      action: Type.Union([
        Type.Literal("pause"),
        Type.Literal("resume"),
        Type.Literal("approve"),
        Type.Literal("cancel")
      ])
    },
    { additionalProperties: false }
  );
  type Params = { projectId: string; id: string; name: string };
  const owned = (request: FastifyRequest<{ Params: Params }>) =>
    projects.getProject(request.params.projectId, identityFor(request).owner_id);
  const get = (request: FastifyRequest<{ Params: Params }>) => {
    const work = store.get(request.params.id, identityFor(request).owner_id);
    const identity = identityFor(request);
    if (
      work?.dag_binding?.organization_dispatch &&
      (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
    )
      return null;
    return work?.project_id === request.params.projectId ? work : null;
  };
  app.get<{ Params: Params }>(base, { schema: { params } }, (request, reply) => {
    if (!owned(request)) return reply.code(404).send({ error: "PROJECT_NOT_FOUND" });
    const identity = identityFor(request);
    return {
      items: store
        .list(request.params.projectId, identity.owner_id)
        .filter(
          (work) =>
            !work.dag_binding?.organization_dispatch ||
            (identity.actor_kind === "owner" && identity.actor_id === identity.owner_id)
        )
    };
  });
  const driveOwner = (identity: IdentityContext) =>
    identity.actor_kind === "owner" && identity.actor_id === identity.owner_id;
  const driveFailure = (error: DriveStorageError) => ({
    status:
      error.code === "BACKUP_NOT_FOUND"
        ? 404
        : error.code === "BACKUP_BUSY"
          ? 429
          : error.code === "DRIVE_NOT_CONFIGURED"
            ? 503
            : /^(DRIVE_AUTH_|DRIVE_CONNECTION_|DRIVE_GRANT_|WORK_DRIVE_|OWNER_DATA_|BACKUP_CACHE_)/.test(
                  error.code
                )
              ? 409
              : 502,
    error: error.code
  });
  app.get<{ Params: Params }>(
    base + "/drive-materials",
    { schema: { params } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const identity = identityFor(request);
      if (!owned(request) || !driveOwner(identity))
        return reply.code(404).send({ error: "PROJECT_NOT_FOUND" });
      if (!options.drive) return { items: [] };
      try {
        return { items: options.drive.workFiles(identity.owner_id) };
      } catch (error) {
        if (!(error instanceof DriveStorageError)) throw error;
        if (error.code === "DRIVE_AUTH_REQUIRED") return { items: [] };
        const failure = driveFailure(error);
        return reply.code(failure.status).send({ error: failure.error });
      }
    }
  );
  app.post<{ Params: Params; Body: DriveWorkSourceRef }>(
    base + "/drive-materials/preview",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: DriveWorkSourceRefSchema }
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const identity = identityFor(request);
      if (!owned(request) || !driveOwner(identity))
        return reply.code(404).send({ error: "PROJECT_NOT_FOUND" });
      try {
        if (!options.drive) throw new DriveStorageError("DRIVE_NOT_CONFIGURED");
        const material = await options.drive.readForWork(identity.owner_id, request.body);
        material.assertCurrent();
        return {
          source: material.source,
          content: material.attachment.content,
          bytes: Buffer.byteLength(material.attachment.content)
        };
      } catch (error) {
        if (!(error instanceof DriveStorageError)) throw error;
        const failure = driveFailure(error);
        return reply.code(failure.status).send({ error: failure.error });
      }
    }
  );
  app.post<{ Params: Params; Body: CreateManagerWork }>(
    base,
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: { params, body: CreateManagerWorkSchema }
    },
    async (request, reply) => {
      const identity = identityFor(request);
      if (!owned(request)) return reply.code(404).send({ error: "PROJECT_NOT_FOUND" });
      const output = request.body.output_contract;
      if (
        output?.kind === "game_project" &&
        output.edit_file &&
        (output.runtime || request.body.drive_source)
      )
        return reply.code(400).send({ error: "INVALID_GAME_EDIT_SCOPE" });
      if (
        output?.kind === "website" &&
        output.edit_file &&
        (output.page_slugs || output.design || request.body.drive_source)
      )
        return reply.code(400).send({ error: "INVALID_WEBSITE_EDIT_SCOPE" });
      const ref = request.body.drive_source;
      if (ref && !driveOwner(identity)) return reply.code(404).send({ error: "PROJECT_NOT_FOUND" });
      try {
        let material;
        if (
          ref &&
          !store.findRequest(
            request.params.projectId,
            identity.owner_id,
            request.body.client_request_id
          )
        ) {
          if (!options.drive) throw new DriveStorageError("DRIVE_NOT_CONFIGURED");
          material = await options.drive.readForWork(identity.owner_id, ref);
        }
        const result = store.create(
          request.params.projectId,
          identity.owner_id,
          identity.actor_id,
          request.body,
          false,
          undefined,
          undefined,
          material
        );
        return result
          ? reply.code(201).send(result)
          : reply.code(409).send({ error: "PROJECT_INACTIVE" });
      } catch (error) {
        if (error instanceof DriveStorageError) {
          const failure = driveFailure(error);
          return reply.code(failure.status).send({ error: failure.error });
        }
        if (error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );
  const chats = options.chats;
  if (chats) {
    const sourceParams = Type.Object({ chatId: EntityIdSchema, messageId: EntityIdSchema });
    app.post<{ Params: { chatId: string; messageId: string } }>(
      "/api/v1/chats/:chatId/messages/:messageId/work",
      { schema: { params: sourceParams } },
      (request, reply) => {
        reply.header("Cache-Control", "private, no-store");
        const { owner_id: owner, actor_id: actor, actor_kind: actorKind } = identityFor(request);
        const { chatId, messageId } = request.params;
        const chat = chats.getChat(chatId, owner);
        const message = chat && chats.getMessage(chatId, messageId, owner);
        if (
          actorKind !== "owner" ||
          actor !== owner ||
          chat?.mode !== "work" ||
          chat.confidential ||
          message?.role !== "user" ||
          message.status !== "completed" ||
          chats.workspace.context(chatId, owner).excluded_ids.includes(messageId)
        )
          return reply.code(404).send({ error: "WORK_CHAT_SOURCE_NOT_FOUND" });
        const attachments = (message.attachments ?? []).filter((file) => "content" in file);
        if (
          attachments.length !== (message.attachments ?? []).length ||
          !message.content.trim() ||
          message.content.length > 8000
        )
          return reply.code(422).send({ error: "WORK_CHAT_SOURCE_UNSUPPORTED" });
        const projectId =
          chat.project_id ??
          sha256(JSON.stringify(["chat-work-project", owner, chatId])).slice(0, 40);
        const goal = message.content;
        const id = sha256(JSON.stringify(["chat-work", owner, chatId, messageId])).slice(0, 40);
        try {
          store.assertWritable(owner);
          const accepted = store.findChatHandoff(owner, id);
          if (accepted) return reply.send({ id: accepted.id, project_id: accepted.project_id });
          if (!chat.project_id && !projects.getProject(projectId, owner))
            projects.createEmptyProject(projectId, "Поручение Koswork", owner);
          const work = store.create(
            projectId,
            owner,
            actor,
            { client_request_id: id, goal, worker_role: "analyst" },
            false,
            undefined,
            undefined,
            undefined,
            {
              source: {
                chat_id: chatId,
                message_id: messageId,
                sha256: sha256(goal),
                files: attachments.map(({ name, content }) => ({ name, sha256: sha256(content) }))
              },
              attachments
            }
          );
          return work
            ? reply.code(201).send({ id: work.id, project_id: work.project_id })
            : reply.code(409).send({ error: "PROJECT_INACTIVE" });
        } catch (error) {
          if (error instanceof ManagerWorkConflict || error instanceof IdempotencyConflictError)
            return reply.code(409).send({ error: error.message });
          throw error;
        }
      }
    );
  }
  app.get<{ Params: Params }>(base + "/:id", { schema: { params } }, (request, reply) => {
    const work = get(request);
    return work ?? reply.code(404).send({ error: "WORK_NOT_FOUND" });
  });
  app.put<{ Params: Params; Body: { version: number; instructions: string } }>(
    base + "/:id/plan",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            version: Type.Integer({ minimum: 1 }),
            instructions: Type.String({ minLength: 1, maxLength: 6000, pattern: "\\S" })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const work = get(request);
      if (!work) return reply.code(404).send({ error: "WORK_NOT_FOUND" });
      const identity = identityFor(request);
      if (
        identity.actor_kind !== "owner" ||
        identity.actor_id !== identity.owner_id ||
        work.request.output_contract ||
        work.dag_binding?.organization_dispatch ||
        work.status !== "awaiting_approval" ||
        !work.plan
      )
        return reply.code(409).send({ error: "WORK_PLAN_NOT_EDITABLE" });
      const instructions = request.body.instructions.trim();
      if (work.plan.instructions === instructions) return work;
      if (work.version !== request.body.version)
        return reply.code(409).send({ error: "STALE_EXECUTION" });
      try {
        return store.save(
          { ...work, plan: { ...work.plan, instructions } },
          "Владелец уточнил план"
        );
      } catch (error) {
        if (error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );
  app.post<{
    Params: Params;
    Body: { version: number; action: "pause" | "resume" | "approve" | "cancel" };
  }>(base + "/:id/control", { schema: { params, body: control } }, (request, reply) => {
    if (!get(request)) return reply.code(404).send({ error: "WORK_NOT_FOUND" });
    try {
      return coordinator.control(
        request.params.id,
        identityFor(request).owner_id,
        request.body.version,
        request.body.action
      );
    } catch (error) {
      if (error instanceof ManagerWorkConflict)
        return reply.code(409).send({ error: error.message });
      throw error;
    }
  });
  app.post<{ Params: Params; Body: { expected_version: number; answer: string } }>(
    base + "/:id/supplier-answer",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 1 }),
            answer: Type.String({ minLength: 1, maxLength: 8000 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const work = get(request);
      if (!work) return reply.code(404).send({ error: "WORK_NOT_FOUND" });
      try {
        return coordinator.answerSupplierQuestion(
          work,
          request.body.expected_version,
          request.body.answer
        );
      } catch (error) {
        if (error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );
  // Owner acceptance of the finished result. Separate from plan approval.
  app.post<{ Params: Params; Body: { expected_version: number } }>(
    base + "/:id/result/accept",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          { expected_version: Type.Integer({ minimum: 1, maximum: 1_000_000 }) },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      if (!get(request)) return reply.code(404).send({ error: "WORK_NOT_FOUND" });
      const identity = identityFor(request);
      try {
        return store.acceptResult(
          request.params.id,
          identity.owner_id,
          identity.actor_id,
          request.body.expected_version
        );
      } catch (error) {
        if (error instanceof ManagerWorkConflict)
          return reply
            .code(error.message === "WORK_NOT_FOUND" ? 404 : 409)
            .send({ error: error.message });
        throw error;
      }
    }
  );
  app.post<{ Params: Params; Body: { version: number; feedback: string } }>(
    base + "/:id/result/revise",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: Type.Object(
          {
            version: Type.Integer({ minimum: 1 }),
            feedback: Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const work = get(request);
      if (!work) return reply.code(404).send({ error: "WORK_NOT_FOUND" });
      const identity = identityFor(request);
      if (
        identity.actor_kind !== "owner" ||
        identity.actor_id !== identity.owner_id ||
        work.status !== "completed" ||
        work.dag_binding?.organization_dispatch ||
        !work.draft?.files.length ||
        work.request.output_contract ||
        work.materials?.drive_source
      )
        return reply.code(409).send({ error: "WORK_RESULT_NOT_REVISABLE" });
      const { owner_id: owner, actor_id: actor } = identity;
      const { version } = request.body;
      const feedback = request.body.feedback.trim();
      const id = sha256(JSON.stringify(["work-result-revision", work.id, version, feedback])).slice(
        0,
        40
      );
      try {
        store.assertWritable(owner);
        const existing = store.findRequest(work.project_id, owner, id);
        if (existing) {
          const accepted = JSON.parse(existing.state_json) as ManagerWork;
          if (
            accepted.revision_source?.work_id !== work.id ||
            accepted.revision_source.version !== version
          )
            throw new ManagerWorkConflict("IDEMPOTENCY_CONFLICT");
          return reply.send(accepted);
        }
        if (version !== work.version) throw new ManagerWorkConflict("STALE_EXECUTION");
        const goal = `Доработай сохранённые файлы предыдущего результата.\nЗамечания владельца:\n${feedback}\n\nПредыдущая цель:\n${work.request.goal}`;
        if (goal.length > 8000) throw new ManagerWorkConflict("WORK_REVISION_GOAL_LIMIT");
        const files = work.draft.files.map(({ name }) => {
          const content = store.file(work.id, owner, name);
          if (content === null) throw new ManagerWorkConflict("ARTIFACT_INTEGRITY_MISMATCH");
          const materialName = `previous-${name}`;
          return {
            source: { name, material_name: materialName, sha256: sha256(content) },
            attachment: { name: materialName, content }
          };
        });
        const previousCopies = new Set(
          work.revision_source?.files.map(({ material_name }) => material_name)
        );
        const revised = store.create(
          work.project_id,
          owner,
          actor,
          {
            client_request_id: id,
            goal,
            worker_role: work.request.worker_role,
            require_critic: true
          },
          false,
          undefined,
          undefined,
          undefined,
          {
            ...(work.chat_source ? { source: work.chat_source } : {}),
            revision: {
              work_id: work.id,
              version,
              files: files.map(({ source }) => source)
            },
            attachments: files.map(({ attachment }) => attachment),
            ...(work.materials
              ? {
                  priorMaterials: {
                    ...work.materials,
                    attachments: work.materials.attachments.filter(
                      ({ name }) => !previousCopies.has(name)
                    )
                  }
                }
              : {})
          }
        );
        return revised
          ? reply.code(201).send(revised)
          : reply.code(409).send({ error: "PROJECT_INACTIVE" });
      } catch (error) {
        if (error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
    }
  );
  app.get<{ Params: Params }>(
    base + "/:id/files/:name",
    { schema: { params } },
    (request, reply) => {
      reply.header("cache-control", "private, no-store");
      if (!get(request)) return reply.code(404).send({ error: "WORK_NOT_FOUND" });
      let content: string | null;
      try {
        content = store.file(request.params.id, identityFor(request).owner_id, request.params.name);
      } catch (error) {
        if (error instanceof ManagerWorkConflict)
          return reply.code(409).send({ error: error.message });
        throw error;
      }
      if (content === null) return reply.code(404).send({ error: "FILE_NOT_FOUND" });
      return reply
        .header(
          "content-disposition",
          'attachment; filename="' + encodeURIComponent(request.params.name) + '"'
        )
        .header("x-content-type-options", "nosniff")
        .type("text/plain; charset=utf-8")
        .send(content);
    }
  );
}
