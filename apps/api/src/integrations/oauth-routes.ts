import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import type { McpRouteDependencies } from "../mcp-routes.js";
import { SERVICE_CONNECTORS, type ServiceId } from "../service-integrations.js";
import type { ServiceAccounts } from "./oauth-runtime.js";
import { registerServiceWriteRoutes } from "./service-write-routes.js";
import { serviceProvider } from "./oauth-providers.js";
import { MailMeetings, type ProjectRead } from "./mail-meetings.js";
import { registerMailMeetings } from "./mail-meeting-routes.js";
export function registerServiceOAuthRoutes(
  app: FastifyInstance,
  accounts: ServiceAccounts | undefined,
  deps: McpRouteDependencies,
  read?: ProjectRead
) {
  const origin = new URL(deps.origin).origin;
  const owner = (request: FastifyRequest, project: string) => {
    const identity = deps.identityFor(request);
    if (
      identity.actor_kind !== "owner" ||
      identity.actor_id !== identity.owner_id ||
      !deps.projects?.getProject(project, identity.owner_id)
    )
      throw Error("PROJECT_NOT_FOUND");
    if (
      !deps.ownerActive(identity.owner_id) ||
      deps.stop?.getBlockingStop(project, identity.owner_id) ||
      !deps.stop
    )
      throw Error("SERVICE_STOPPED");
    return identity;
  };
  const service = (id: string): ServiceId => {
    if (!SERVICE_CONNECTORS.some((item) => item.id === id)) throw Error("SERVICE_NOT_FOUND");
    if (!serviceProvider(id as ServiceId)) throw Error("SERVICE_OAUTH_UNAVAILABLE");
    return id as ServiceId;
  };
  app.register((routes) => {
    routes.addHook("onRequest", (request, reply, done) => {
      reply
        .header("Cache-Control", "private, no-store")
        .header("Referrer-Policy", "no-referrer")
        .header("X-Content-Type-Options", "nosniff");
      if (request.method !== "GET" && request.headers.origin !== origin) {
        void reply.code(403).send({ error: { code: "SERVICE_ORIGIN_DENIED" } });
        return;
      }
      done();
    });
    routes.setErrorHandler((error, _request, reply) => {
      const code =
        error instanceof Error &&
        /^(?:SERVICE_[A-Z_]+|OWNER_DATA_FENCED|PROJECT_NOT_FOUND)$/u.test(error.message)
          ? error.message
          : "SERVICE_REQUEST_FAILED";
      return reply
        .code(
          code.endsWith("NOT_FOUND")
            ? 404
            : code === "SERVICE_OAUTH_UNAVAILABLE"
              ? 503
              : code === "SERVICE_STOPPED" ||
                  code === "OWNER_DATA_FENCED" ||
                  code === "SERVICE_CONNECTION_CHANGED" ||
                  code === "SERVICE_PREVIEW_STALE" ||
                  code === "SERVICE_WORK_RESULT_CHANGED" ||
                  code === "SERVICE_CANNOT_CANCEL" ||
                  code === "SERVICE_RECONNECT_REQUIRED"
                ? 409
                : 400
        )
        .send({ error: { code } });
    });
    if (accounts) registerServiceWriteRoutes(routes, accounts, owner);
    if (accounts && read) registerMailMeetings(routes, new MailMeetings(accounts, read), owner);
    const path = "/api/v1/projects/:projectId/integrations/accounts";
    const params = Type.Object({
      projectId: Type.String({ minLength: 1, maxLength: 128 }),
      serviceId: Type.String({ minLength: 1, maxLength: 64 })
    });
    const empty = Type.Object({}, { additionalProperties: false });
    routes.post<{ Params: { projectId: string; serviceId: string }; Body: { enabled: boolean } }>(
      path + "/:serviceId/chat",
      {
        bodyLimit: 1024,
        schema: {
          params,
          body: Type.Object({ enabled: Type.Boolean() }, { additionalProperties: false })
        }
      },
      (request) => {
        const identity = owner(request, request.params.projectId),
          id = service(request.params.serviceId);
        if (!accounts) throw Error("SERVICE_OAUTH_UNAVAILABLE");
        accounts.store.setChat(
          { ownerId: identity.owner_id, projectId: request.params.projectId, service: id },
          request.body.enabled
        );
        return { chat_enabled: request.body.enabled };
      }
    );
    routes.post<{
      Params: { projectId: string; serviceId: string };
      Body: { access?: "read" | "write" };
    }>(
      path + "/:serviceId/connect",
      {
        bodyLimit: 1024,
        schema: {
          params,
          body: Type.Object(
            { access: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("write")])) },
            { additionalProperties: false }
          )
        }
      },
      (request) => {
        const identity = owner(request, request.params.projectId),
          id = service(request.params.serviceId);
        if (!accounts) throw Error("SERVICE_OAUTH_UNAVAILABLE");
        return accounts.begin(
          identity,
          request.params.projectId,
          id,
          request.body.access === "write"
        );
      }
    );
    routes.post<{ Params: { projectId: string; serviceId: string } }>(
      path + "/:serviceId/disconnect",
      { bodyLimit: 1024, schema: { params, body: empty } },
      (request) => {
        const identity = owner(request, request.params.projectId),
          id = service(request.params.serviceId);
        if (!accounts) throw Error("SERVICE_OAUTH_UNAVAILABLE");
        accounts.disconnect({
          ownerId: identity.owner_id,
          projectId: request.params.projectId,
          service: id
        });
        return { state: "disconnected", provider_grant: "retained_until_revoked_at_provider" };
      }
    );
    routes.post<{
      Params: { projectId: string };
      Body: { state: string; proof: string; code?: string; denied?: boolean };
    }>(
      path + "/finish",
      {
        bodyLimit: 4096,
        schema: {
          params: Type.Object({ projectId: params.properties.projectId }),
          body: Type.Object(
            {
              state: Type.String({ pattern: "^[A-Za-z0-9_-]{43}$" }),
              proof: Type.String({ pattern: "^[A-Za-z0-9_-]{43}$" }),
              code: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
              denied: Type.Optional(Type.Boolean())
            },
            { additionalProperties: false }
          )
        }
      },
      (request) => {
        const identity = owner(request, request.params.projectId);
        if (!accounts) throw Error("SERVICE_OAUTH_UNAVAILABLE");
        if (Boolean(request.body.code) === Boolean(request.body.denied))
          throw Error("SERVICE_OAUTH_FAILED");
        return accounts.finish(identity, request.params.projectId, request.body);
      }
    );
    routes.get<{
      Params: { provider: string };
      Querystring: { state?: string; code?: string; error?: string };
    }>(
      "/api/v1/integrations/oauth/:provider/callback",
      {
        logLevel: "warn",
        schema: {
          params: Type.Object({
            provider: Type.String({ pattern: "^(google|microsoft|slack|notion)$" })
          }),
          querystring: Type.Object({
            state: Type.Optional(Type.String({ maxLength: 43 })),
            code: Type.Optional(Type.String({ maxLength: 2048 })),
            error: Type.Optional(Type.String({ maxLength: 128 }))
          })
        }
      },
      (request, reply) => {
        const identity = deps.identityFor(request);
        const target =
          identity.actor_kind === "owner" &&
          identity.actor_id === identity.owner_id &&
          deps.ownerActive(identity.owner_id) &&
          accounts
            ? accounts.callback(identity, request.params.provider, request.query)
            : `${origin}/?surface=apps#integration_result=failed`;
        return reply.code(303).header("Location", target).send();
      }
    );
  });
}
