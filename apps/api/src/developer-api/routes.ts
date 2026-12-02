import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { setTimeout as wait } from "node:timers/promises";
import { createHash, createHmac } from "node:crypto";
import {
  DeveloperChatRequestSchema,
  DeveloperTaskRequestSchema,
  type DeveloperChatRequest,
  type DeveloperTaskRequest,
  type DeveloperScope,
  type IdentityContext
} from "@cosmora/contracts";
import { DeveloperApiStore, DeveloperApiError } from "@cosmora/db";
import { runParallelRoute } from "./parallel-route.js";
import type { ModelGateway, ModelGatewayStreamEvent } from "@cosmora/model-gateway";
import type { ChatService } from "@cosmora/core";
import type { DeveloperTaskRuntime } from "./task-runtime.js";
import { developerWebhookUrl } from "./webhook-runtime.js";

export interface DeveloperApiDependencies {
  app: FastifyInstance;
  store: DeveloperApiStore;
  identityFor: (request: FastifyRequest) => IdentityContext;
  gateway: ModelGateway;
  chat: ChatService;
  tasks?: DeveloperTaskRuntime;
}

/** External v1 surface. Owners administer keys with session auth; client keys only use scopes. */
export function registerDeveloperApiRoutes(deps: DeveloperApiDependencies) {
  const { app, store, identityFor, gateway, chat } = deps;
  const activeStreams = new Map<string, AbortController>();
  const base = "/api/v1/developer/v1";
  app.register((routes) => {
    routes.setValidatorCompiler(TypeBoxValidatorCompiler);
    routes.setErrorHandler((error, request, reply) => {
      if (typeof error === "object" && error !== null && "validation" in error)
        return reply.code(400).send({ error: { code: "INVALID_REQUEST" } });
      if (error instanceof DeveloperApiError) {
        const status =
          error.code === "TASK_EXECUTOR_UNAVAILABLE"
            ? 503
            : error.code.endsWith("NOT_FOUND")
              ? 404
              : error.code === "SCOPE_DENIED" || error.code === "OWNER_DATA_FENCED"
                ? 403
                : error.code === "TASK_CONFLICT"
                  ? 409
                  : error.code.startsWith("KEY_")
                    ? 401
                    : 400;
        return reply.code(status).send({
          error: { type: "developer_api_error", code: error.code, message: error.message }
        });
      }
      return reply
        .code(500)
        .send({ error: { type: "server_error", code: "INTERNAL", message: "Internal error" } });
    });
    routes.addHook("onSend", async (request, reply, payload) => {
      if (request.routeOptions.url?.startsWith(base))
        reply
          .header("Cache-Control", "private, no-store")
          .header("X-Content-Type-Options", "nosniff");
      return payload;
    });

    const scopes = (request: FastifyRequest, required: DeveloperScope) => {
      const identity = identityFor(request);
      const keyId = identity.actor_id;
      store.requireScope(keyId, required);
      return identity;
    };
    const ownerOnly = (request: FastifyRequest) => {
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.session_id.startsWith("developer:"))
        throw new DeveloperApiError("SCOPE_DENIED");
      return identity.owner_id;
    };

    routes.post(
      `${base}/keys`,
      {
        schema: {
          body: Type.Object({
            scopes: Type.Array(Type.String({ minLength: 1, maxLength: 64 }), {
              minItems: 1,
              maxItems: 7
            }),
            ttl_ms: Type.Optional(Type.Integer({ minimum: 1000, maximum: 7776000000 }))
          })
        }
      },
      (request) => {
        const owner = ownerOnly(request);
        const body = request.body as { scopes: string[]; ttl_ms?: number };
        return store.issue(owner, body.scopes as DeveloperScope[], body.ttl_ms ?? 3_600_000);
      }
    );
    routes.get(`${base}/keys`, (request) => ({ keys: store.list(ownerOnly(request)) }));
    routes.delete(
      `${base}/keys/:keyId`,
      { schema: { params: Type.Object({ keyId: Type.String() }) } },
      (request) => {
        const owner = ownerOnly(request);
        return store.revoke(owner, (request.params as { keyId: string }).keyId);
      }
    );

    routes.post(
      `${base}/chat/completions`,
      { schema: { body: DeveloperChatRequestSchema } },
      async (request, reply) => {
        scopes(request, "chat.write");
        const body = request.body as DeveloperChatRequest;
        const requestId =
          body.client_request_id ??
          "dchat_" + createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 24);
        const identity = identityFor(request);
        // Client request IDs are only unique within one key, never globally.
        const executionId =
          "developer_" +
          createHash("sha256")
            .update(JSON.stringify([identity.owner_id, identity.actor_id, requestId]))
            .digest("hex");
        const recordUsage = async (
          event: Extract<ModelGatewayStreamEvent, { type: "response.completed" }>,
          id = requestId,
          parent?: string
        ) => {
          if (event.usage.inputTokens === null || event.usage.outputTokens === null) return null;
          const usage = {
            request_id: id,
            ...(parent ? { run_id: parent } : {}),
            model: event.model,
            input_tokens: event.usage.inputTokens,
            output_tokens: event.usage.outputTokens,
            ...(event.timing ?? {})
          };
          if (!(await usageValid(usage))) return null;
          store.requireScope(identity.actor_id, "chat.write");
          store.recordUsage(identity.owner_id, identity.actor_id, usage);
          return usage;
        };
        const modelRequest = chat.buildRequest({
          chatId: "developer:" + identity.owner_id,
          runId: executionId,
          messages: []
        });
        modelRequest.messages = body.messages.map((m) => ({ role: m.role, content: m.content }));
        if (body.mode === "fast") modelRequest.routing.optimize_for = "latency";
        modelRequest.request_id = executionId;
        modelRequest.idempotency_key = executionId;

        if (body.stream) {
          if (activeStreams.has(executionId))
            return reply.code(409).send({ error: { code: "STREAM_CONFLICT" } });
          const controller = new AbortController();
          activeStreams.set(executionId, controller);
          const onClose = () => controller.abort();
          reply.raw.once("close", onClose);
          reply.hijack();
          reply.raw.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            Connection: "keep-alive"
          });
          try {
            for await (const event of gateway.stream(modelRequest, controller.signal)) {
              if (controller.signal.aborted) break;
              store.requireScope(identity.actor_id, "chat.write");
              if (event.type === "text.delta")
                reply.raw.write(
                  `event: message.delta\ndata: ${JSON.stringify({ delta: event.delta })}\n\n`
                );
              else if (event.type === "response.completed") {
                const usage = await recordUsage(event);
                reply.raw.write(`event: run.completed\ndata: ${JSON.stringify({ usage })}\n\n`);
              }
            }
          } catch {
            // The HTTP response is already streaming; never expose provider diagnostics.
            if (!controller.signal.aborted && !reply.raw.destroyed)
              reply.raw.write(
                'event: run.failed\ndata: {"error":{"code":"GENERATION_FAILED"}}\n\n'
              );
          } finally {
            if (controller.signal.aborted && !reply.raw.destroyed)
              reply.raw.write('event: run.cancelled\ndata: {"cancelled":true}\n\n');
            activeStreams.delete(executionId);
            reply.raw.off("close", onClose);
            reply.raw.end();
          }
          return reply;
        }
        if (body.mode === "parallel" && !body.stream) {
          const lastMessage = body.messages.at(-1);
          const userText = lastMessage?.role === "user" ? lastMessage.content : "";
          const controller = new AbortController();
          const onClose = () => controller.abort();
          reply.raw.once("close", onClose);
          if (request.raw.aborted) controller.abort();
          const partAttempts = new Map<string, number>();
          try {
            const parallel = await runParallelRoute({
              text: userText,
              signal: controller.signal,
              execute: async ({ part, prompt, signal }) => {
                const partRequest = structuredClone(modelRequest);
                partRequest.messages = [
                  ...modelRequest.messages.slice(0, -1),
                  { role: "user", content: prompt }
                ];
                const attempt = (partAttempts.get(part.id) ?? 0) + 1;
                partAttempts.set(part.id, attempt);
                const childId = executionId + ":" + part.id + ":" + attempt;
                partRequest.request_id = childId;
                partRequest.idempotency_key = childId;
                let text = "";
                for await (const event of gateway.stream(partRequest, signal)) {
                  signal.throwIfAborted();
                  if (event.type === "text.delta") text += event.delta;
                  else if (event.type === "response.completed")
                    await recordUsage(event, childId, requestId);
                }
                const verdict = /^PASS\b/u.test(text.trim()) ? "PASS" : "RETRY";
                return { text, verdict };
              }
            });
            if (parallel) {
              return {
                id: requestId,
                object: "chat.completion",
                model: body.model ?? "kosmora-parallel",
                choices: [
                  {
                    index: 0,
                    message: { role: "assistant", content: parallel.answer },
                    finish_reason: "stop"
                  }
                ],
                parallel: {
                  parts: parallel.parts,
                  review: parallel.review,
                  total_ms: parallel.total_ms
                }
              };
            }
          } finally {
            reply.raw.off("close", onClose);
          }
        }
        let answer = "";
        let usage: Awaited<ReturnType<typeof recordUsage>> = null;
        for await (const event of gateway.stream(modelRequest)) {
          if (event.type === "text.delta") answer += event.delta;
          else if (event.type === "response.completed") usage = await recordUsage(event);
        }
        return {
          id: requestId,
          object: "chat.completion",
          model: body.model ?? "kosmora-default",
          choices: [
            { index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }
          ],
          usage
        };
      }
    );

    routes.get(`${base}/usage`, (request) => {
      const identity = scopes(request, "chat.read");
      return { usage: store.listUsage(identity.owner_id, identity.actor_id) };
    });

    routes.get(
      `${base}/tasks/:taskId/usage`,
      {
        schema: { params: Type.Object({ taskId: Type.String() }) }
      },
      (request) => {
        const identity = scopes(request, "tasks.read");
        const id = (request.params as { taskId: string }).taskId;
        if (deps.tasks) deps.tasks.get(identity.owner_id, identity.actor_id, id);
        return {
          source: "model_usage_ledger",
          usage: store.taskUsage(identity.owner_id, identity.actor_id, id)
        };
      }
    );

    routes.post(
      `${base}/chat/completions/:requestId/cancel`,
      { schema: { params: Type.Object({ requestId: Type.String() }) } },
      (request, reply) => {
        const identity = scopes(request, "chat.write");
        const id = (request.params as { requestId: string }).requestId;
        const executionId =
          "developer_" +
          createHash("sha256")
            .update(JSON.stringify([identity.owner_id, identity.actor_id, id]))
            .digest("hex");
        const controller = activeStreams.get(executionId);
        if (!controller) return reply.code(404).send({ error: { code: "STREAM_NOT_FOUND" } });
        controller.abort();
        // The streaming handler releases the slot after the generator stops.
        return { request_id: id, cancelled: true };
      }
    );

    routes.post(
      `${base}/tasks`,
      { schema: { body: DeveloperTaskRequestSchema } },
      (request, reply) => {
        const identity = scopes(request, "tasks.write");
        if (!deps.tasks) throw new DeveloperApiError("TASK_EXECUTOR_UNAVAILABLE");
        const task = deps.tasks.create(
          identity.owner_id,
          identity.actor_id,
          request.body as DeveloperTaskRequest
        );
        return reply.code(201).send(task);
      }
    );
    routes.get(`${base}/tasks`, (request) => {
      const identity = scopes(request, "tasks.read");
      return {
        tasks:
          deps.tasks?.list(identity.owner_id, identity.actor_id) ??
          store.listTasks(identity.owner_id, identity.actor_id)
      };
    });
    routes.get(
      `${base}/tasks/:taskId`,
      { schema: { params: Type.Object({ taskId: Type.String() }) } },
      (request) => {
        const identity = scopes(request, "tasks.read");
        const id = (request.params as { taskId: string }).taskId;
        return (
          deps.tasks?.get(identity.owner_id, identity.actor_id, id) ??
          store.taskForKey(identity.owner_id, identity.actor_id, id)
        );
      }
    );
    routes.post(
      `${base}/tasks/:taskId/cancel`,
      { schema: { params: Type.Object({ taskId: Type.String() }) } },
      (request) => {
        const identity = scopes(request, "tasks.write");
        const id = (request.params as { taskId: string }).taskId;
        if (deps.tasks) return deps.tasks.cancel(identity.owner_id, identity.actor_id, id);
        store.taskForKey(identity.owner_id, identity.actor_id, id);
        return store.setTaskStatus(
          identity.owner_id,
          (request.params as { taskId: string }).taskId,
          "cancelled"
        );
      }
    );

    routes.get(
      `${base}/tasks/:taskId/files/:fileName`,
      {
        schema: {
          params: Type.Object(
            {
              taskId: Type.String({ minLength: 1, maxLength: 128 }),
              fileName: Type.String({
                minLength: 1,
                maxLength: 100,
                pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]*\\.(md|txt|json|html|css|js|ts|py|csv)$"
              })
            },
            { additionalProperties: false }
          )
        }
      },
      (request, reply) => {
        const identity = scopes(request, "tasks.read");
        store.requireScope(identity.actor_id, "files.read");
        if (!deps.tasks) throw new DeveloperApiError("TASK_EXECUTOR_UNAVAILABLE");
        const { taskId, fileName } = request.params as { taskId: string; fileName: string };
        const content = deps.tasks.file(identity.owner_id, identity.actor_id, taskId, fileName);
        return reply
          .header("Content-Disposition", `attachment; filename="${fileName}"`)
          .type("application/octet-stream")
          .send(content);
      }
    );

    routes.get<{ Params: { taskId: string } }>(
      `${base}/tasks/:taskId/events`,
      {
        schema: { params: Type.Object({ taskId: Type.String({ minLength: 1, maxLength: 128 }) }) }
      },
      async (request, reply) => {
        const { owner_id, actor_id } = scopes(request, "tasks.read");
        if (!deps.tasks) throw new DeveloperApiError("TASK_EXECUTOR_UNAVAILABLE");
        const id = request.params.taskId;
        // Reject foreign IDs before streaming headers are sent.
        let task = deps.tasks.get(owner_id, actor_id, id);
        const disconnected = new AbortController();
        const onClose = () => disconnected.abort();
        reply.raw.once("close", onClose);
        const deadline = AbortSignal.any([disconnected.signal, AbortSignal.timeout(30_000)]);
        reply.hijack();
        reply.raw.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Accel-Buffering": "no"
        });
        let previous = "";
        try {
          while (!deadline.aborted) {
            store.requireScope(actor_id, "tasks.read");
            const data = JSON.stringify(task);
            if (data !== previous) {
              reply.raw.write("event: task.status\ndata: " + data + "\n\n");
              previous = data;
            }
            if (["completed", "failed", "cancelled"].includes(task.status)) break;
            await wait(250, undefined, { signal: deadline });
            store.requireScope(actor_id, "tasks.read");
            task = deps.tasks.get(owner_id, actor_id, id);
          }
        } catch (error) {
          if (!deadline.aborted && !reply.raw.destroyed)
            reply.raw.write(
              "event: task.error\ndata: " +
                JSON.stringify({
                  code: error instanceof DeveloperApiError ? error.code : "TASK_SYNC_FAILED"
                }) +
                "\n\n"
            );
        } finally {
          reply.raw.off("close", onClose);
          if (!reply.raw.destroyed) reply.raw.end();
        }
      }
    );

    routes.post(
      `${base}/webhooks`,
      {
        schema: {
          body: Type.Object({
            url: Type.String({ minLength: 8, maxLength: 2048 }),
            events: Type.Array(
              Type.Union([
                Type.Literal("task.completed"),
                Type.Literal("task.failed"),
                Type.Literal("task.cancelled")
              ]),
              { minItems: 1, maxItems: 3, uniqueItems: true }
            )
          })
        }
      },
      (request, reply) => {
        const identity = scopes(request, "webhooks.write");
        const body = request.body as { url: string; events: string[] };
        let url: URL;
        try {
          url = developerWebhookUrl(body.url);
        } catch {
          throw new DeveloperApiError("INVALID_REQUEST");
        }
        return reply
          .code(201)
          .send(
            store.subscribe(identity.owner_id, url.href, body.events, new Date(), identity.actor_id)
          );
      }
    );
    const subscriptionOwner = (request: FastifyRequest) => {
      const identity = identityFor(request);
      if (identity.session_id.startsWith("developer:")) {
        store.requireScope(identity.actor_id, "webhooks.write");
        return { owner: identity.owner_id, key: identity.actor_id };
      }
      return { owner: ownerOnly(request), key: undefined };
    };
    routes.get(`${base}/webhooks`, (request) => {
      const { owner, key } = subscriptionOwner(request);
      return { subscriptions: store.subscriptions(owner, key) };
    });
    routes.delete(
      `${base}/webhooks/:webhookId`,
      { schema: { params: Type.Object({ webhookId: Type.String() }) } },
      (request) => {
        const { owner, key } = subscriptionOwner(request);
        store.revokeWebhook(owner, (request.params as { webhookId: string }).webhookId, key);
        return { ok: true };
      }
    );
    routes.get<{ Params: { webhookId: string } }>(
      `${base}/webhooks/:webhookId/deliveries`,
      { schema: { params: Type.Object({ webhookId: Type.String() }) } },
      (request) => {
        const identity = scopes(request, "webhooks.write");
        return {
          deliveries: store.webhookDeliveries(
            identity.owner_id,
            identity.actor_id,
            request.params.webhookId
          )
        };
      }
    );

    // A scoped parser preserves the exact signed bytes while ordinary JSON API routes retain their parser.
    routes.register((inbound, _options, done) => {
      inbound.removeContentTypeParser("application/json");
      inbound.addContentTypeParser(
        "application/json",
        { parseAs: "buffer" },
        (_request, body, next) => next(null, body)
      );
      inbound.post<{ Params: { webhookId: string }; Body: Buffer }>(
        `${base}/webhooks/receive/:webhookId`,
        { bodyLimit: 32_768, schema: { params: Type.Object({ webhookId: Type.String() }) } },
        (request, reply) => {
          const key = store.signingKey(request.params.webhookId);
          const signature = request.headers["x-kosmora-signature"];
          const timestamp = request.headers["x-kosmora-timestamp"];
          const invalidSignature = () =>
            reply.code(401).send({ error: { code: "INVALID_SIGNATURE" } });
          const raw = request.body;
          if (
            !key ||
            !Buffer.isBuffer(raw) ||
            typeof signature !== "string" ||
            !/^[a-f0-9]{64}$/.test(signature)
          )
            return invalidSignature();
          const mac = createHmac("sha256", key);
          if (timestamp !== undefined) {
            if (
              typeof timestamp !== "string" ||
              !/^\d{10}$/.test(timestamp) ||
              Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300
            )
              return invalidSignature();
            mac.update(timestamp + ".");
          }
          if (!DeveloperApiStore.safeEqual(signature, mac.update(raw).digest("hex")))
            return invalidSignature();
          let body: { delivery_id?: string; event?: string; attempt?: number } | null;
          try {
            body = JSON.parse(raw.toString("utf8")) as typeof body;
          } catch {
            body = null;
          }
          if (
            !body ||
            typeof body.event !== "string" ||
            !body.event ||
            body.event.length > 64 ||
            (body.attempt !== undefined && (!Number.isInteger(body.attempt) || body.attempt < 1)) ||
            (timestamp !== undefined &&
              (typeof body.delivery_id !== "string" ||
                !/^dld_[a-f0-9]{24}$/.test(body.delivery_id) ||
                body.delivery_id !== request.headers["x-kosmora-delivery-id"]))
          )
            return reply.code(400).send({ error: { code: "INVALID_REQUEST" } });
          const owner = store.ownerOfWebhook(request.params.webhookId);
          if (!owner) return reply.code(404).send({ error: { code: "WEBHOOK_NOT_FOUND" } });
          store.recordDelivery(
            owner,
            request.params.webhookId,
            body.event,
            body,
            body.attempt ?? 1
          );
          return { ok: true, event: body.event, attempt: body.attempt ?? 1 };
        }
      );
      done();
    });
  });
}

async function usageValid(usage: unknown) {
  const { Value } = await import("typebox/value");
  const { DeveloperUsageSchema } = await import("@cosmora/contracts");
  return Value.Check(DeveloperUsageSchema, usage);
}
