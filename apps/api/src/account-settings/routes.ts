import type { FastifyInstance, FastifyRequest } from "fastify";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import { MirageUnavailable } from "./mirage.js";
import type { ExecutionPreferences } from "./execution-profile.js";
import { AccountFinanceSummarySchema, type IdentityContext } from "@cosmora/contracts";
import { accountFinanceSummary } from "./finance-summary.js";
import {
  CommunicationConflict,
  communicationPreferences,
  updateCommunication,
  type CommunicationUpdate
} from "./communication-preferences.js";
import { CommunicationUpdateSchema } from "./communication-preferences-schema.js";
import {
  PreferenceConflictError,
  type AccountStore,
  type PreferenceUpdate
} from "./account-store.js";

const prefs = Type.Object(
  {
    expected_version: Type.Integer({ minimum: 0 }),
    relay_enabled: Type.Boolean(),
    response_language: Type.Union([Type.Literal("ru"), Type.Literal("en")]),
    optimize_for: Type.Union([
      Type.Literal("balanced"),
      Type.Literal("cost"),
      Type.Literal("latency"),
      Type.Literal("quality")
    ]),
    preferred_provider: Type.Union([Type.String({ maxLength: 128 }), Type.Null()]),
    preferred_model: Type.Union([Type.String({ maxLength: 256 }), Type.Null()]),
    chat_style: Type.Union([
      Type.Literal("standard"),
      Type.Literal("concise"),
      Type.Literal("detailed")
    ]),
    task_decomposition: Type.Optional(Type.Boolean()),
    max_total_tokens: Type.Union([Type.Integer({ minimum: 1, maximum: 2000000000 }), Type.Null()]),
    display_name: Type.Optional(Type.String({ maxLength: 80 })),
    user_gender: Type.Optional(
      Type.Union([Type.Literal("masculine"), Type.Literal("feminine"), Type.Literal("neutral")])
    ),
    assistant_gender: Type.Optional(
      Type.Union([Type.Literal("masculine"), Type.Literal("feminine"), Type.Literal("neutral")])
    )
  },
  { additionalProperties: false }
);
const param = Type.Object({ chatId: Type.String({ minLength: 1, maxLength: 128 }) });
const replyError = (message: string) => ({ error: { code: "VALIDATION_ERROR", message } });
export function registerAccountRoutes(
  app: FastifyInstance,
  store: AccountStore,
  identityFor: (request: FastifyRequest) => IdentityContext,
  model: { provider: string; model: string; capabilities: Record<string, boolean> }
): void {
  const supportedEfforts = /^(gpt-[56]|o[1-9])/i.test(model.model) ? ["low", "medium", "high"] : [];
  const communicationPath = "/api/v1/personal-settings/communication";
  app.get(communicationPath, (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
    return { communication: communicationPreferences(store.sqlite, identity.owner_id) };
  });
  app.put(
    communicationPath,
    {
      schema: { body: CommunicationUpdateSchema },
      validatorCompiler: TypeBoxValidatorCompiler
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
      try {
        return {
          communication: updateCommunication(
            store.sqlite,
            identity.owner_id,
            request.body as CommunicationUpdate
          )
        };
      } catch (error) {
        if (error instanceof CommunicationConflict)
          return reply.code(409).send({ error: { code: error.message } });
        throw error;
      }
    }
  );
  app.put(
    "/api/v1/personal-settings/execution",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          {
            expected_version: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
            model_profile: Type.Union([
              Type.Literal("mercurius"),
              Type.Literal("mars"),
              Type.Literal("jupiter"),
              Type.Literal("saturnus"),
              Type.Literal("mirage")
            ]),
            autonomy: Type.Integer({ minimum: 0, maximum: 6 }),
            turbo: Type.Boolean()
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) => {
      const identity = identityFor(request);
      if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
        return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
      try {
        return {
          execution: store.setExecution(
            identity.owner_id,
            request.body as Omit<ExecutionPreferences, "version"> & { expected_version: number }
          )
        };
      } catch (error) {
        if (error instanceof MirageUnavailable)
          return reply.code(403).send({ error: { code: "MIRAGE_UNAVAILABLE" } });
        if (error instanceof PreferenceConflictError)
          return reply.code(409).send(replyError("Execution settings changed in another tab"));
        throw error;
      }
    }
  );
  app.put(
    "/api/v1/personal-settings/reasoning",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        body: Type.Object(
          {
            effort: Type.Union([
              Type.Null(),
              Type.Literal("low"),
              Type.Literal("medium"),
              Type.Literal("high")
            ])
          },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const { effort } = request.body as { effort: "low" | "medium" | "high" | null };
      if (effort !== null && !supportedEfforts.includes(effort))
        return reply.code(400).send(replyError("Selected model does not support reasoning effort"));
      store.setReasoning(identityFor(request).owner_id, effort);
      return { effort, supported_efforts: supportedEfforts };
    }
  );
  app.get("/api/v1/personal-settings", (request) =>
    Promise.resolve({
      settings: store.get(identityFor(request).owner_id),
      execution: store.getExecution(identityFor(request).owner_id),
      profiles: store.modelProfiles(identityFor(request).owner_id),
      available_models: [model],
      relay_default: false,
      reasoning: {
        effort: store.getReasoning(identityFor(request).owner_id),
        supported_efforts: supportedEfforts
      }
    })
  );
  app.put(
    "/api/v1/personal-settings",
    { schema: { body: prefs }, validatorCompiler: TypeBoxValidatorCompiler },
    async (request, reply) => {
      const owner = identityFor(request).owner_id;
      const body = request.body as PreferenceUpdate;
      if (
        (body.preferred_provider !== null && body.preferred_provider !== model.provider) ||
        (body.preferred_model !== null && body.preferred_model !== model.model) ||
        Boolean(body.preferred_model) !== Boolean(body.preferred_provider)
      )
        return reply
          .status(400)
          .send(replyError("Only verified, configured model routes are selectable"));
      try {
        return { settings: store.update(owner, body) };
      } catch (e) {
        if (e instanceof PreferenceConflictError)
          return reply.status(409).send(replyError("Settings were updated elsewhere"));
        throw e;
      }
    }
  );
  app.get(
    "/api/v1/personal-settings/chats/:chatId",
    { schema: { params: param } },
    async (request, reply) => {
      const { chatId } = request.params as { chatId: string };
      const owner = identityFor(request).owner_id;
      if (
        !store.sqlite
          .prepare("SELECT 1 FROM general_chats WHERE id=? AND owner_id=?")
          .get(chatId, owner)
      )
        return reply.status(404).send(replyError("Chat not found"));
      return {
        relay_enabled: store.getRelay(owner, chatId),
        override: store.chatRelayOverride(owner, chatId)
      };
    }
  );
  app.put(
    "/api/v1/personal-settings/chats/:chatId",
    {
      validatorCompiler: TypeBoxValidatorCompiler,
      schema: {
        params: param,
        body: Type.Object(
          { relay_enabled: Type.Union([Type.Boolean(), Type.Null()]) },
          { additionalProperties: false }
        )
      }
    },
    async (request, reply) => {
      const owner = identityFor(request).owner_id;
      const { chatId } = request.params as { chatId: string };
      if (
        !store.sqlite
          .prepare("SELECT 1 FROM general_chats WHERE id=? AND owner_id=?")
          .get(chatId, owner)
      )
        return reply.status(404).send(replyError("Chat not found"));
      store.setChatRelay(
        owner,
        chatId,
        (request.body as { relay_enabled: boolean | null }).relay_enabled
      );
      return {
        relay_enabled: store.getRelay(owner, chatId),
        override: store.chatRelayOverride(owner, chatId)
      };
    }
  );
  app.get("/api/v1/personal-settings/usage", (request) =>
    Promise.resolve(store.usage(identityFor(request).owner_id))
  );
  app.get("/api/v1/personal-settings/plans/lifecycle", (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
    return store.planLifecycle(identity.owner_id);
  });
  app.get("/api/v1/personal-settings/plans", (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
    return store.planCatalog();
  });
  app.get("/api/v1/personal-settings/usage/quota", (request, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
    return store.quotaStatus(identity.owner_id);
  });
  app.get(
    "/api/v1/personal-settings/usage/finance",
    {
      schema: { response: { 200: AccountFinanceSummarySchema } }
    },
    (request, reply) => {
      reply.header("Cache-Control", "no-store");
      return accountFinanceSummary(store.sqlite, identityFor(request).owner_id);
    }
  );
}
