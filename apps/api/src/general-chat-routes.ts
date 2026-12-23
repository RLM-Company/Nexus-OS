import { registerChatSkillRoutes } from "./chat-skill-routes.js";
import { startChatStreamHeartbeat } from "./chat-stream-heartbeat.js";
import { readRunProgress } from "./chat-run-progress.js";
import { registerChatWorkspaceRoutes } from "./chat-workspace-routes.js";
import {
  ContextTooLargeError,
  MemoryContextIncompleteError,
  contextMemoryUsage,
  selectContextBundle
} from "@cosmora/core";
import { TypeBoxValidatorCompiler, type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import {
  ApiErrorSchema,
  EntityIdSchema,
  ChatMemorySchema,
  UpdateChatMemorySchema,
  CreateChatBranchSchema,
  ChatBranchListSchema,
  ForkChatSchema,
  ForkChatResponseSchema,
  CreateGeneralChatRequestSchema,
  CreateGeneralChatMessageRequestSchema,
  isValidChatAttachments,
  GeneralChatDetailResponseSchema,
  GeneralChatListResponseSchema,
  GeneralChatMessageAcceptedResponseSchema,
  RunCancelResponseSchema,
  type GeneralChatMessageAcceptedResponse,
  type IdentityContext,
  type ApiError,
  type StreamEvent
} from "@cosmora/contracts";
import type { ChatService } from "@cosmora/core";
import {
  ChatSkillError,
  GeneralChatBusyError,
  ChatMemoryConflictError,
  ChatBranchValidationError,
  type EmergencyStopStore,
  type GeneralChatStore,
  type StoredGeneralChatMessage,
  type StoredGeneralChatRun,
  type ProjectStore,
  type ProjectMemoryStore,
  type ProjectMembershipStore
} from "@cosmora/db";
import { projectAccess } from "./project-access.js";
import {
  GatewayRunError,
  type ModelGateway,
  type ModelGatewayStreamEvent
} from "@cosmora/model-gateway";
import type { ServerConfig } from "@cosmora/config";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { EmergencyStopActivatedError, type RuntimeMetrics } from "./operations.js";
import type { AccountStore } from "./account-settings/account-store.js";
import { ownerIdentityPrompt } from "./account-settings/owner-identity.js";
import { MODEL_PROFILES } from "./account-settings/execution-profile.js";
import type { WebSearch } from "./web-search.js";
import { applyKosmoraActions, ChatActionError, searchSourcesMarkdown } from "./kosmora-actions.js";
import { projectChatContext } from "./project-chat-context.js";
import {
  streamWithServices,
  servicesForChat,
  type ServiceToolAccess
} from "./integrations/chat-tools.js";
import {
  QuotaExceededError,
  RelayExecution,
  RelayProtectionError,
  RelayUnavailableError
} from "./account-settings/relay-execution.js";

export type ActiveModelRun = {
  projectId: string | null;
  ownerId: string;
  controller: AbortController;
};

export interface GeneralChatRouteOptions {
  serviceTools?: ServiceToolAccess;
  app: FastifyInstance;
  accountStore?: AccountStore;
  store: GeneralChatStore;
  projectStore?: ProjectStore;
  projectMembership?: ProjectMembershipStore;
  projectMemory?: ProjectMemoryStore;
  modelGateway: ModelGateway;
  taskSplitRoutes?: ServerConfig["chatTaskSplitRoutes"];
  chat: ChatService;
  runtimeMetrics: RuntimeMetrics;
  activeRuns: Map<string, ActiveModelRun>;
  runObservers: Set<AbortController>;
  runExecutionMode?: "stream" | "background";
  identityFor(request: FastifyRequest): IdentityContext;
  emergencyStopStore?: EmergencyStopStore;
  /** Explicit web search action support for the stream execution path. */
  search?: WebSearch;
}

const error = (
  requestId: string,
  code: ApiError["error"]["code"],
  message: string,
  retryable = false
): ApiError => ({
  error: { code, message, request_id: requestId, retryable }
});

const acceptedResponse = (
  accepted: NonNullable<ReturnType<GeneralChatStore["findByClientMessageId"]>>
): GeneralChatMessageAcceptedResponse => ({
  chat: accepted.chat,
  user_message: accepted.userMessage,
  run_id: accepted.run.id,
  stream_url: `/api/v1/chat-runs/${accepted.run.id}/events`
});

const sendEvent = (reply: FastifyReply, event: StreamEvent): void => {
  if (reply.raw.destroyed || reply.raw.writableEnded) return;
  reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
};

const end = (reply: FastifyReply): void => {
  if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
};

const replayMessageSnapshot = (
  reply: FastifyReply,
  runId: string,
  message: StoredGeneralChatMessage
): void => {
  sendEvent(reply, {
    type: "run.started",
    data: { run_id: runId, timestamp: new Date().toISOString() }
  });
  sendEvent(reply, {
    type: "message.started",
    data: { run_id: runId, message_id: message.id }
  });
  if (message.content) {
    sendEvent(reply, {
      type: "message.delta",
      data: { run_id: runId, message_id: message.id, seq: 0, delta: message.content }
    });
  }
};

const replay = (
  reply: FastifyReply,
  runId: string,
  message: StoredGeneralChatMessage,
  provider: string,
  model: string
): void => {
  replayMessageSnapshot(reply, runId, message);
  sendEvent(reply, {
    type: "message.completed",
    data: {
      run_id: runId,
      message_id: message.id,
      size: message.content.length,
      finish_reason: "replayed"
    }
  });
  sendEvent(reply, {
    type: "run.completed",
    data: { run_id: runId, provider, model_resolved: model }
  });
};

const waitForObserverPoll = async (signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, 50);
    // This wait belongs to an active response. Keep it referenced until the
    // response closes; otherwise a final persisted state can wait for another
    // unrelated handle to wake the event loop. Abort clears the timer above.
    signal.addEventListener("abort", done, { once: true });
  });
};

const observePersistedRun = async (
  reply: FastifyReply,
  store: GeneralChatStore,
  initialRun: StoredGeneralChatRun,
  ownerId: string,
  signal: AbortSignal
): Promise<void> => {
  let observedMessageId: string | null = null;
  let sentLength = 0;
  let sequence = 0;
  let progressSequence = 0;

  const observeMessage = (run: StoredGeneralChatRun, message: StoredGeneralChatMessage): void => {
    if (observedMessageId !== message.id) {
      observedMessageId = message.id;
      sentLength = 0;
      sequence = 0;
      sendEvent(reply, {
        type: "run.started",
        data: { run_id: run.id, timestamp: run.updated_at }
      });
      sendEvent(reply, {
        type: "message.started",
        data: { run_id: run.id, message_id: message.id }
      });
    }
    if (message.content.length > sentLength) {
      sendEvent(reply, {
        type: "message.delta",
        data: {
          run_id: run.id,
          message_id: message.id,
          seq: sequence++,
          delta: message.content.slice(sentLength)
        }
      });
      sentLength = message.content.length;
    }
  };

  while (!signal.aborted && !reply.raw.destroyed && !reply.raw.writableEnded) {
    const run = store.getRun(initialRun.id, ownerId);
    if (!run) {
      sendEvent(reply, {
        type: "run.failed",
        data: { run_id: initialRun.id, error_code: "RUN_NOT_FOUND", retryable: false }
      });
      break;
    }
    const message = store.getAssistantMessage(run.id, ownerId);

    if (run.status === "cancelled") {
      if (message) observeMessage(run, message);
      sendEvent(reply, { type: "run.cancelled", data: { run_id: run.id } });
      break;
    }
    if (run.status === "failed") {
      if (message) observeMessage(run, message);
      sendEvent(reply, {
        type: "run.failed",
        data: {
          run_id: run.id,
          error_code: message?.error_code ?? "INTERRUPTED",
          retryable: false
        }
      });
      break;
    }
    if (run.status === "succeeded" && message) {
      if (observedMessageId === null) {
        replay(reply, run.id, message, run.provider ?? "unknown", run.model_resolved ?? "unknown");
      } else {
        observeMessage(run, message);
        sendEvent(reply, {
          type: "message.completed",
          data: {
            run_id: run.id,
            message_id: message.id,
            size: message.content.length,
            finish_reason: "observed"
          }
        });
        sendEvent(reply, {
          type: "run.completed",
          data: {
            run_id: run.id,
            provider: run.provider ?? "unknown",
            model_resolved: run.model_resolved ?? "unknown"
          }
        });
      }
      break;
    }
    if (run.status === "running" && message) observeMessage(run, message);
    if (run.status === "running") {
      const progress = readRunProgress(store, ownerId, run.id);
      if (progress && progress.data.sequence > progressSequence) {
        sendEvent(reply, progress);
        progressSequence = progress.data.sequence;
      }
    }

    await waitForObserverPoll(signal);
  }
};

export const registerGeneralChatRoutes = (options: GeneralChatRouteOptions): void => {
  registerChatSkillRoutes(options.app, options.store.skills, (request) =>
    options.identityFor(request)
  );
  registerChatWorkspaceRoutes(options.app, options.store.workspace, (request) =>
    options.identityFor(request)
  );
  const app = options.app.withTypeProvider<TypeBoxTypeProvider>();
  const runsExecuteInBackground = options.runExecutionMode === "background";
  const params = Type.Object(
    { chatId: Type.String({ minLength: 1 }) },
    { additionalProperties: false }
  );
  const runParams = Type.Object(
    { runId: Type.String({ minLength: 1 }) },
    { additionalProperties: false }
  );

  app.get(
    "/api/v1/chats/:chatId/branches",
    {
      schema: { params, response: { 200: ChatBranchListSchema, 404: ApiErrorSchema } }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const family = options.store.listChatBranches(
        request.params.chatId,
        options.identityFor(request).owner_id
      );
      if (!family) {
        reply.code(404).send(error(request.id, "CHAT_NOT_FOUND", "Chat not found"));
        return;
      }
      return family;
    }
  );
  app.post(
    "/api/v1/chats/:chatId/branches/fork",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: ForkChatSchema,
        response: {
          200: ForkChatResponseSchema,
          201: ForkChatResponseSchema,
          400: ApiErrorSchema,
          404: ApiErrorSchema,
          409: ApiErrorSchema
        }
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const fork = options.store.createChatBranch(
          request.params.chatId,
          options.identityFor(request).owner_id,
          request.body
        );
        if (!fork) {
          reply
            .code(404)
            .send(error(request.id, "CHAT_NOT_FOUND", "Чат или сообщение не найдено."));
          return;
        }
        reply.code(fork.duplicate ? 200 : 201).send({ chat: fork.chat });
      } catch (cause) {
        if (cause instanceof ChatBranchValidationError) {
          reply.code(400).send(error(request.id, "VALIDATION_ERROR", cause.message));
          return;
        }
        throw cause;
      }
    }
  );

  app.post(
    "/api/v1/chats/:chatId/branches",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: CreateChatBranchSchema,
        response: {
          200: GeneralChatMessageAcceptedResponseSchema,
          201: GeneralChatMessageAcceptedResponseSchema,
          400: ApiErrorSchema,
          404: ApiErrorSchema,
          409: ApiErrorSchema
        }
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const accepted = options.store.createChatBranch(
          request.params.chatId,
          options.identityFor(request).owner_id,
          request.body
        );
        if (!accepted) {
          reply
            .code(404)
            .send(error(request.id, "CHAT_NOT_FOUND", "Чат или сообщение не найдено."));
          return;
        }
        reply.code(accepted.duplicate ? 200 : 201).send(acceptedResponse(accepted));
      } catch (cause) {
        if (cause instanceof GeneralChatBusyError) {
          reply
            .code(409)
            .send(
              error(request.id, "CONFLICT", "Остановите текущий ответ перед созданием варианта.")
            );
          return;
        }
        if (cause instanceof ChatBranchValidationError) {
          reply.code(400).send(error(request.id, "VALIDATION_ERROR", cause.message));
          return;
        }
        throw cause;
      }
    }
  );

  app.get(
    "/api/v1/chats/:chatId/memory",
    {
      schema: {
        params,
        response: { 200: Type.Object({ memory: ChatMemorySchema }), 404: ApiErrorSchema }
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const memory = options.store.getChatMemory(
        request.params.chatId,
        options.identityFor(request).owner_id
      );
      if (!memory) {
        reply.code(404).send(error(request.id, "CHAT_NOT_FOUND", "Chat not found"));
        return;
      }
      return { memory };
    }
  );
  app.put(
    "/api/v1/chats/:chatId/memory",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params,
        body: UpdateChatMemorySchema,
        response: {
          200: Type.Object({ memory: ChatMemorySchema }),
          404: ApiErrorSchema,
          409: ApiErrorSchema
        }
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      try {
        const memory = options.store.updateChatMemory(
          request.params.chatId,
          options.identityFor(request).owner_id,
          request.body.memory_notes,
          request.body.expected_version
        );
        if (!memory) {
          reply.code(404).send(error(request.id, "CHAT_NOT_FOUND", "Chat not found"));
          return;
        }
        return { memory };
      } catch (cause) {
        if (cause instanceof GeneralChatBusyError || cause instanceof ChatMemoryConflictError) {
          reply
            .code(409)
            .send(
              error(
                request.id,
                "CONFLICT",
                cause instanceof GeneralChatBusyError
                  ? "Остановите ответ перед изменением памяти чата."
                  : "Память чата изменена в другой вкладке. Загрузите сохранённую версию."
              )
            );
          return;
        }
        throw cause;
      }
    }
  );

  app.delete("/api/v1/chats/:chatId", { schema: { params } }, async (request, reply) => {
    try {
      if (!options.store.deleteChat(request.params.chatId, options.identityFor(request).owner_id))
        return reply.code(404).send(error(request.id, "CHAT_NOT_FOUND", "Chat not found"));
      return reply.code(204).send();
    } catch (cause) {
      if (cause instanceof GeneralChatBusyError)
        return reply
          .code(409)
          .send(error(request.id, "CONFLICT", "Остановите ответ перед удалением чата."));
      throw cause;
    }
  });

  app.patch(
    "/api/v1/chats/:chatId",
    {
      schema: {
        params,
        body: Type.Object(
          {
            title: Type.Optional(Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" })),
            archived: Type.Optional(Type.Boolean()),
            project_id: Type.Optional(
              Type.Union([Type.String({ minLength: 1, maxLength: 128 }), Type.Null()])
            ),
            confidential: Type.Optional(Type.Boolean())
          },
          { additionalProperties: false, minProperties: 1 }
        )
      }
    },
    async (request, reply) => {
      try {
        const chat = options.store.updateChat(
          request.params.chatId,
          options.identityFor(request).owner_id,
          request.body
        );
        return chat
          ? { chat }
          : reply.code(404).send(error(request.id, "CHAT_NOT_FOUND", "Chat not found"));
      } catch (cause) {
        if (cause instanceof Error && cause.message === "PROJECT_NOT_FOUND")
          return reply.code(404).send(error(request.id, "PROJECT_NOT_FOUND", "Проект не найден."));
        if (cause instanceof GeneralChatBusyError)
          return reply
            .code(409)
            .send(
              error(
                request.id,
                "VALIDATION_ERROR",
                "Остановите ответ перед переносом чата в архив или проект."
              )
            );
        throw cause;
      }
    }
  );

  app.get(
    "/api/v1/chats",
    {
      schema: {
        querystring: Type.Object(
          {
            archived: Type.Optional(Type.Boolean({ default: false })),
            project_id: Type.Optional(Type.String({ minLength: 1 }))
          },
          { additionalProperties: false }
        ),
        response: { 200: GeneralChatListResponseSchema }
      }
    },
    (request) => ({
      items: options.store.listChats(
        options.identityFor(request).owner_id,
        request.query.archived,
        request.query.project_id ?? undefined
      )
    })
  );

  app.post(
    "/api/v1/chats",
    {
      schema: {
        body: CreateGeneralChatRequestSchema,
        response: {
          200: GeneralChatMessageAcceptedResponseSchema,
          201: GeneralChatMessageAcceptedResponseSchema,
          400: ApiErrorSchema,
          404: ApiErrorSchema,
          409: ApiErrorSchema
        }
      }
    },
    async (request, reply) => {
      if (!isValidChatAttachments(request.body.attachments ?? [])) {
        return reply
          .status(400)
          .send(error(request.id, "VALIDATION_ERROR", "Invalid text attachments"));
      }
      let accepted;
      try {
        accepted = options.store.createChat(
          request.body.initial_message,
          request.body.client_message_id,
          options.identityFor(request).owner_id,
          request.body.attachments,
          request.body.mode,
          {
            task_skills: request.body.task_skills,
            web_search: Boolean(request.body.web_search),
            text_action: request.body.text_action ?? null
          },
          request.body.project_id ?? null
        );
      } catch (cause) {
        if (cause instanceof ChatSkillError)
          return reply
            .status(cause.status)
            .send(
              error(
                request.id,
                cause.status === 409 ? "CONFLICT" : "VALIDATION_ERROR",
                cause.message
              )
            );
        if (cause instanceof Error && cause.message === "PROJECT_NOT_FOUND")
          return reply
            .status(404)
            .send(error(request.id, "PROJECT_NOT_FOUND", "Проект не найден."));
        throw cause;
      }
      return reply.status(accepted.duplicate ? 200 : 201).send(acceptedResponse(accepted));
    }
  );

  app.get(
    "/api/v1/chat-send-receipts/:clientMessageId",
    {
      schema: {
        params: Type.Object({
          clientMessageId: EntityIdSchema
        }),
        querystring: Type.Object(
          { chat_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })) },
          { additionalProperties: false }
        ),
        response: { 200: GeneralChatMessageAcceptedResponseSchema, 404: ApiErrorSchema }
      }
    },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const receipt = options.store.findByClientMessageId(
        request.params.clientMessageId,
        options.identityFor(request).owner_id
      );
      if (!receipt || (request.query.chat_id && receipt.chat.id !== request.query.chat_id)) {
        return reply
          .status(404)
          .send(error(request.id, "CHAT_SEND_RECEIPT_NOT_FOUND", "Send receipt not found"));
      }
      return acceptedResponse(receipt);
    }
  );

  app.get(
    "/api/v1/chats/:chatId",
    {
      schema: {
        params,
        response: { 200: GeneralChatDetailResponseSchema, 404: ApiErrorSchema }
      }
    },
    async (request, reply) => {
      const ownerId = options.identityFor(request).owner_id;
      const chat = options.store.getChat(request.params.chatId, ownerId);
      if (!chat) {
        return reply.status(404).send(error(request.id, "CHAT_NOT_FOUND", "Chat not found"));
      }
      return { chat, messages: options.store.listMessages(chat.id, ownerId) };
    }
  );

  app.post(
    "/api/v1/chats/:chatId/messages",
    {
      schema: {
        params,
        body: CreateGeneralChatMessageRequestSchema,
        response: {
          200: GeneralChatMessageAcceptedResponseSchema,
          202: GeneralChatMessageAcceptedResponseSchema,
          400: ApiErrorSchema,
          404: ApiErrorSchema,
          409: ApiErrorSchema
        }
      }
    },
    async (request, reply) => {
      if (!isValidChatAttachments(request.body.attachments ?? [])) {
        return reply
          .status(400)
          .send(error(request.id, "VALIDATION_ERROR", "Invalid text attachments"));
      }
      if (request.body.enqueue && !runsExecuteInBackground)
        return reply
          .status(409)
          .send(error(request.id, "CONFLICT", "Background queue unavailable"));
      try {
        const accepted = options.store.createMessage(
          request.params.chatId,
          request.body.content,
          request.body.client_message_id,
          options.identityFor(request).owner_id,
          request.body.attachments,
          {
            task_skills: request.body.task_skills,
            web_search: Boolean(request.body.web_search),
            text_action: request.body.text_action ?? null
          },
          runsExecuteInBackground && request.body.enqueue === true
        );
        if (!accepted) {
          return reply.status(404).send(error(request.id, "CHAT_NOT_FOUND", "Chat not found"));
        }
        return reply.status(accepted.duplicate ? 200 : 202).send(acceptedResponse(accepted));
      } catch (cause) {
        if (cause instanceof ChatSkillError)
          return reply
            .status(cause.status)
            .send(
              error(
                request.id,
                cause.status === 409 ? "CONFLICT" : "VALIDATION_ERROR",
                cause.message
              )
            );
        if (cause instanceof GeneralChatBusyError) {
          return reply
            .status(409)
            .send(error(request.id, "CONFLICT", "Wait for the current chat response to finish"));
        }
        throw cause;
      }
    }
  );

  app.post(
    "/api/v1/chat-runs/:runId/cancel",
    {
      schema: {
        params: runParams,
        response: { 200: RunCancelResponseSchema, 404: ApiErrorSchema, 409: ApiErrorSchema }
      }
    },
    async (request, reply) => {
      const cancelled = options.store.cancelRun(
        request.params.runId,
        options.identityFor(request).owner_id
      );
      if (cancelled === null) {
        return reply.status(404).send(error(request.id, "RUN_NOT_FOUND", "Run not found"));
      }
      if (cancelled === "finished") {
        return reply
          .status(409)
          .send(error(request.id, "RUN_ALREADY_FINISHED", "Run is already finished"));
      }
      options.activeRuns
        .get(request.params.runId)
        ?.controller.abort(new Error("Run was cancelled by the owner"));
      return { run_id: request.params.runId, status: "cancelled" as const };
    }
  );

  app.get(
    "/api/v1/chat-runs/:runId/events",
    { schema: { params: runParams } },
    async (request, reply) => {
      const identity = options.identityFor(request);
      const actor = identity.owner_id;
      // A project member reads a shared run's events; the data owner scope stays
      // unchanged and dataOwnerId is never globally replaced.
      const scope = options.store.runScope(request.params.runId);
      let dataOwnerId = actor;
      if (scope && scope.ownerId !== actor) {
        if (!scope.projectId || !options.projectMembership) {
          return reply.status(404).send(error(request.id, "RUN_NOT_FOUND", "Run not found"));
        }
        const access = projectAccess(options.projectMembership, scope.projectId, actor, "any");
        if (!access || access.ownerId !== scope.ownerId)
          return reply.status(404).send(error(request.id, "RUN_NOT_FOUND", "Run not found"));
        dataOwnerId = scope.ownerId;
      }
      const run = options.store.getRun(request.params.runId, dataOwnerId);
      const conversation = options.store.getConversationForRun(request.params.runId, dataOwnerId);
      if (!run || conversation.length === 0) {
        return reply.status(404).send(error(request.id, "RUN_NOT_FOUND", "Run not found"));
      }
      if (!runsExecuteInBackground && options.activeRuns.has(run.id)) {
        return reply.status(409).send(error(request.id, "CONFLICT", "Run is already streaming"));
      }

      reply.hijack();
      reply.raw.writeHead(200, {
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "content-type": "text/event-stream; charset=utf-8",
        "x-accel-buffering": "no"
      });
      reply.raw.write(": connected\n\n");

      const existing = options.store.getAssistantMessage(run.id, dataOwnerId);
      if (run.status === "cancelled") {
        if (existing) replayMessageSnapshot(reply, run.id, existing);
        sendEvent(reply, { type: "run.cancelled", data: { run_id: run.id } });
        end(reply);
        return reply;
      }
      if (run.status === "failed") {
        if (existing) replayMessageSnapshot(reply, run.id, existing);
        sendEvent(reply, {
          type: "run.failed",
          data: {
            run_id: run.id,
            error_code: existing?.error_code ?? "INTERRUPTED",
            retryable: false
          }
        });
        end(reply);
        return reply;
      }
      if (run.status === "succeeded" && existing) {
        replay(reply, run.id, existing, run.provider ?? "unknown", run.model_resolved ?? "unknown");
        end(reply);
        return reply;
      }

      if (runsExecuteInBackground) {
        const stopHeartbeat = startChatStreamHeartbeat(reply.raw);
        const observer = new AbortController();
        const stopObserving = (): void => observer.abort();
        options.runObservers.add(observer);
        reply.raw.once("close", stopObserving);
        try {
          await observePersistedRun(reply, options.store, run, dataOwnerId, observer.signal);
        } finally {
          stopHeartbeat();
          reply.raw.off("close", stopObserving);
          options.runObservers.delete(observer);
        }
        end(reply);
        return reply;
      }

      if (options.emergencyStopStore?.getProcessStop()) {
        options.store.startAssistantMessage(run.id, dataOwnerId);
        options.store.failRun(run.id, "EMERGENCY_STOP");
        options.runtimeMetrics.runFailed("EMERGENCY_STOP");
        sendEvent(reply, {
          type: "run.failed",
          data: { run_id: run.id, error_code: "EMERGENCY_STOP", retryable: false }
        });
        end(reply);
        return reply;
      }

      const assistant = options.store.startAssistantMessage(run.id, dataOwnerId);
      if (!assistant) {
        end(reply);
        return reply;
      }
      sendEvent(reply, {
        type: "queued",
        data: { run_id: run.id, timestamp: new Date().toISOString() }
      });
      sendEvent(reply, {
        type: "run.started",
        data: { run_id: run.id, timestamp: new Date().toISOString() }
      });
      sendEvent(reply, {
        type: "message.started",
        data: { run_id: run.id, message_id: assistant.id }
      });

      let sequence = 0;
      let size = 0;
      let completed: Extract<ModelGatewayStreamEvent, { type: "response.completed" }> | undefined;
      const controller = new AbortController();
      options.activeRuns.set(run.id, {
        projectId: null,
        ownerId: identity.owner_id,
        controller
      });
      options.runtimeMetrics.runStarted();
      const mainHolds = new Map<number, string>();
      const stopHeartbeat = startChatStreamHeartbeat(reply.raw);
      try {
        let searchSources = "";
        let modelRequest = options.chat.buildRequest({
          includeMessageTimes: true,
          adaptiveUI: true,
          visualResponses: true,
          chatId: run.chat_id,
          runId: run.id,
          messages: await applyKosmoraActions(
            conversation,
            options.search,
            controller.signal,
            (result) => {
              searchSources = searchSourcesMarkdown(result);
            }
          ),
          historyCompaction: options.store.historyCompactionForRun(run.id, identity.owner_id),
          recalledMemory: await (async () => {
            const recalled = await options.store.recallForRunAsync(
              run.id,
              identity.owner_id,
              conversation.slice(-8).map((m) => m.id),
              controller.signal
            );
            const query =
              [...conversation].reverse().find((message) => message.role === "user")?.content ?? "";
            // Production path: owner scope, latest revision and honest matched
            // evidence are selected before the memory is packed into the request.
            return selectContextBundle(recalled, { owner: identity.owner_id, query });
          })(),
          memoryNotes:
            options.store.getChatMemory(run.chat_id, identity.owner_id)?.memory_notes ?? "",
          ...(options.accountStore
            ? {
                identityPrompt: ownerIdentityPrompt(
                  options.accountStore.get(identity.owner_id),
                  MODEL_PROFILES.find(
                    (profile) =>
                      profile.id ===
                      options.accountStore!.getExecution(identity.owner_id).model_profile
                  )?.name ?? null
                )
              }
            : {}),
          ...(options.projectStore && options.projectMemory
            ? {
                projectContext: projectChatContext(run.chat_id, identity.owner_id, {
                  chats: options.store,
                  projects: options.projectStore,
                  memory: options.projectMemory
                })
              }
            : {}),
          skills: options.store.skills.forRun(run.id, identity.owner_id)?.items ?? []
        });
        const originalMemoryRequest = modelRequest;
        const mode = options.store.getChat(run.chat_id, identity.owner_id)?.mode;
        if (mode === "work" || mode === "coscode")
          modelRequest.messages.splice(1, 0, {
            role: "system",
            content:
              mode === "work"
                ? "You are Kosmora Work. Help with professional tasks, deliver concrete results, use context and state uncertainty. Never claim actions or files that were not actually produced."
                : "You are Coscode, the coding workspace of Kosmora. Help implement, debug and review code. Prefer concrete patches and checks. Never claim repository access, execution or commits without actual tool evidence."
          });
        const relay = options.accountStore
          ? new RelayExecution(options.accountStore, options.modelGateway, options.taskSplitRoutes)
          : null;
        if (
          options.accountStore?.getRelay(identity.owner_id, run.chat_id) &&
          !options.accountStore.getExecution(identity.owner_id).turbo &&
          conversation.some((message) => message.attachments?.length)
        )
          throw new RelayProtectionError(
            "Attachments are not translated without explicit format permission"
          );
        const prepared = relay
          ? await relay.prepare(
              identity.owner_id,
              run.chat_id,
              run.id,
              modelRequest,
              controller.signal,
              conversation.findLast((message) => message.role === "user"),
              mode === "kosmora"
            )
          : { request: modelRequest, relay: false };
        modelRequest = prepared.request;
        let usageSnapshot = contextMemoryUsage(modelRequest, originalMemoryRequest);
        const memoryUsage = (attempt: number, phase: "dispatch_boundary" | "provider_completed") =>
          options.store.contextMemory.recordUsage(
            { kind: "chat", id: run.chat_id },
            identity.owner_id,
            {
              run_id: run.id,
              request_id: modelRequest.request_id,
              attempt,
              phase,
              channel: "chat",
              snapshot: usageSnapshot
            }
          );
        let pendingEnglish = "";
        let progressSequence = 0;
        for await (const event of streamWithServices(
          options.modelGateway,
          modelRequest,
          servicesForChat(options.serviceTools, options.store, identity.owner_id, run.chat_id),
          controller.signal,
          (request) => {
            modelRequest = request;
            usageSnapshot = contextMemoryUsage(request, originalMemoryRequest);
          },
          (stage) =>
            sendEvent(reply, {
              type: "run.progress",
              data: { run_id: run.id, sequence: ++progressSequence, stage }
            })
        )) {
          if (event.type === "route.selected") {
            options.runtimeMetrics.routeSelected();
            if (options.accountStore) {
              const hold = options.accountStore.reserve(
                identity.owner_id,
                run.id,
                event.route.attempt,
                event.route.estimated_input_tokens + event.route.max_output_tokens,
                "main",
                run.chat_id,
                event.route.provider_id,
                event.route.model_id
              );
              mainHolds.set(event.route.attempt, hold);
            }
            let reserved: ReturnType<GeneralChatStore["reserveModelUsage"]>;
            try {
              reserved = options.store.reserveModelUsage(run.id, event.route, identity.owner_id);
            } catch (cause) {
              const hold = mainHolds.get(event.route.attempt);
              if (hold) {
                options.accountStore?.releaseBeforeDispatch(hold);
                mainHolds.delete(event.route.attempt);
              }
              throw cause;
            }
            if (!reserved) {
              const hold = mainHolds.get(event.route.attempt);
              if (hold) {
                options.accountStore?.releaseBeforeDispatch(hold);
                mainHolds.delete(event.route.attempt);
              }
              throw new GatewayRunError(
                "ROUTE_UNAVAILABLE",
                event.route.provider_id,
                "Chat run cannot reserve the selected model route",
                false
              );
            }
            memoryUsage(event.route.attempt, "dispatch_boundary");
          } else if (event.type === "route.failed") {
            options.runtimeMetrics.routeFailed(event.errorCode);
            options.store.failModelUsage(run.id, event.route.attempt, event.errorCode);
            const hold = mainHolds.get(event.route.attempt);
            if (hold) options.accountStore?.uncertainReservation(hold, "main");
          } else if (event.type === "tool.call") {
            // Forward the validated call so the chat plan can measure tool time
            // from a real event; no partial argument deltas are ever forwarded.
            sendEvent(reply, {
              type: "tool.call",
              data: {
                run_id: run.id,
                id: event.id,
                name: event.name,
                arguments: event.arguments
              }
            });
          } else if (event.type === "text.delta") {
            if (prepared.relay) {
              pendingEnglish += event.delta;
              continue;
            }
            options.store.appendAssistantDelta(assistant.id, event.delta);
            size += event.delta.length;
            sendEvent(reply, {
              type: "message.delta",
              data: {
                run_id: run.id,
                message_id: assistant.id,
                seq: sequence++,
                delta: event.delta
              }
            });
          } else if (event.type === "response.completed") {
            if (event.finishReason === "tool_calls") {
              options.store.commitModelUsage(run.id, event.provider, event.model, event.usage, {
                attempt: event.route.attempt,
                calculatedCost: event.calculatedCost
              });
              memoryUsage(event.route.attempt, "provider_completed");
              const hold = mainHolds.get(event.route.attempt);
              if (hold) {
                options.accountStore?.completeReservation(
                  hold,
                  "main",
                  event.usage.inputTokens,
                  event.usage.outputTokens
                );
                mainHolds.delete(event.route.attempt);
              }
            } else completed = event;
          }
        }
        if (!completed) {
          throw new GatewayRunError(
            "PROVIDER_ERROR",
            "gateway",
            "Provider stream ended without completion",
            true
          );
        }
        options.store.commitModelUsage(
          run.id,
          completed.provider,
          completed.model,
          completed.usage,
          {
            attempt: completed.route.attempt,
            calculatedCost: completed.calculatedCost
          }
        );
        memoryUsage(completed.route.attempt, "provider_completed");
        const mainHold = mainHolds.get(completed.route.attempt);
        if (mainHold) {
          options.accountStore?.completeReservation(
            mainHold,
            "main",
            completed.usage.inputTokens,
            completed.usage.outputTokens
          );
          mainHolds.delete(completed.route.attempt);
        }
        if (prepared.relay) {
          if (!pendingEnglish.trim()) throw new RelayUnavailableError("Empty provider text");
          const translated = await relay!.finish(
            identity.owner_id,
            run.chat_id,
            run.id,
            modelRequest,
            pendingEnglish,
            controller.signal
          );
          options.store.appendAssistantDelta(assistant.id, translated);
          size += translated.length;
          sendEvent(reply, {
            type: "message.delta",
            data: { run_id: run.id, message_id: assistant.id, seq: sequence++, delta: translated }
          });
        }
        controller.signal.throwIfAborted();
        if (searchSources) {
          options.store.appendAssistantDelta(assistant.id, searchSources);
          size += searchSources.length;
          sendEvent(reply, {
            type: "message.delta",
            data: {
              run_id: run.id,
              message_id: assistant.id,
              seq: sequence++,
              delta: searchSources
            }
          });
        }
        options.store.completeRun(run.id, completed.provider, completed.model, completed.usage, {
          attempt: completed.route.attempt,
          calculatedCost: completed.calculatedCost
        });
        options.runtimeMetrics.runCompleted();
        sendEvent(reply, {
          type: "message.completed",
          data: {
            run_id: run.id,
            message_id: assistant.id,
            size,
            finish_reason: completed.finishReason
          }
        });
        sendEvent(reply, {
          type: "run.completed",
          data: {
            run_id: run.id,
            provider: completed.provider,
            model_resolved: completed.model
          }
        });
      } catch (cause) {
        if (cause instanceof ChatActionError) {
          options.store.failRun(run.id, cause.code);
          options.runtimeMetrics.runFailed("PROVIDER_ERROR");
          sendEvent(reply, {
            type: "run.failed",
            data: { run_id: run.id, error_code: cause.code, retryable: false }
          });
        } else if (controller.signal.reason instanceof EmergencyStopActivatedError) {
          options.store.failRun(run.id, "EMERGENCY_STOP");
          options.runtimeMetrics.runFailed("EMERGENCY_STOP");
          sendEvent(reply, {
            type: "run.failed",
            data: { run_id: run.id, error_code: "EMERGENCY_STOP", retryable: false }
          });
        } else if (options.store.getRun(run.id, identity.owner_id)?.status === "cancelled") {
          options.runtimeMetrics.runCancelled();
          sendEvent(reply, { type: "run.cancelled", data: { run_id: run.id } });
        } else if (controller.signal.aborted) {
          options.store.failRun(run.id, "INTERRUPTED");
          options.runtimeMetrics.runFailed("INTERRUPTED");
          sendEvent(reply, {
            type: "run.failed",
            data: { run_id: run.id, error_code: "INTERRUPTED", retryable: true }
          });
        } else {
          if (
            cause instanceof RelayUnavailableError ||
            cause instanceof RelayProtectionError ||
            cause instanceof QuotaExceededError
          ) {
            const code =
              cause instanceof QuotaExceededError ? "USAGE_LIMIT_EXCEEDED" : "RELAY_UNAVAILABLE";
            options.store.failRun(run.id, code);
            options.runtimeMetrics.runFailed("PROVIDER_ERROR");
            sendEvent(reply, {
              type: "run.failed",
              data: { run_id: run.id, error_code: code, retryable: false }
            });
          } else if (cause instanceof MemoryContextIncompleteError) {
            options.store.failRun(run.id, "MEMORY_CONTEXT_INCOMPLETE");
            options.runtimeMetrics.runFailed("CONTEXT_TOO_LARGE");
            sendEvent(reply, {
              type: "run.failed",
              data: { run_id: run.id, error_code: "MEMORY_CONTEXT_INCOMPLETE", retryable: false }
            });
          } else {
            const gatewayError =
              cause instanceof ContextTooLargeError
                ? new GatewayRunError("CONTEXT_TOO_LARGE", "gateway", cause.message, false)
                : cause instanceof GatewayRunError
                  ? cause
                  : new GatewayRunError("PROVIDER_ERROR", "gateway", "Model gateway failed", true, {
                      cause
                    });
            options.store.failRun(run.id, gatewayError.code);
            options.runtimeMetrics.runFailed(gatewayError.code);
            sendEvent(reply, {
              type: "run.failed",
              data: {
                run_id: run.id,
                error_code: gatewayError.code,
                retryable: gatewayError.retryable
              }
            });
          }
        }
      } finally {
        stopHeartbeat();
        for (const hold of mainHolds.values())
          options.accountStore?.uncertainReservation(hold, "main");
        options.activeRuns.delete(run.id);
      }
      end(reply);
      return reply;
    }
  );
};
