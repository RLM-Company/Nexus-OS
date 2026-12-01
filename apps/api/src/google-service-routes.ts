import type { FastifyInstance, FastifyRequest } from "fastify";
import { Type } from "typebox";
import { TypeBoxValidatorCompiler } from "@fastify/type-provider-typebox";
import type { IdentityContext } from "@cosmora/contracts";
import { DriveStorageError } from "./cloud-storage/google-drive.js";
import { GoogleServiceError } from "./cloud-storage/google-mail-calendar-contract.js";
import type { GoogleMailCalendarService } from "./cloud-storage/google-mail-calendar-service.js";
import type { AutomationStore } from "@cosmora/db";

/** Status→HTTP mapping for structured service errors. Conflicts and revoked
 * access are 409; missing grants/connections are 409 too (not 401): the owner
 * session is valid, the SERVICE access is what expired. */
const STATUS_BY_CODE: Record<string, number> = {
  SERVICE_UNKNOWN: 400,
  SERVICE_INVALID_REQUEST: 400,
  SERVICE_INVALID_RECIPIENT: 400,
  SERVICE_INVALID_SUBJECT: 400,
  SERVICE_INVALID_BODY: 400,
  SERVICE_INVALID_ID: 400,
  SERVICE_INVALID_EVENT_TIME: 400,
  SERVICE_RECIPIENT_NOT_CONFIGURED: 409,
  SERVICE_RECIPIENT_NOT_ALLOWED: 403,
  SERVICE_NOT_CONNECTED: 409,
  SERVICE_TOKEN_EXPIRED: 409,
  SERVICE_AUTH_REQUIRED: 409,
  SERVICE_OPERATION_NOT_FOUND: 404,
  SERVICE_OPERATION_NOT_READY: 409,
  SERVICE_OPERATION_INCOMPLETE: 409,
  SERVICE_OPERATION_FAILED: 409,
  SERVICE_OPERATION_ALREADY_RESERVATED: 409,
  SERVICE_REMOTE_REJECTED: 409,
  SERVICE_REMOTE_INVALID: 502,
  SERVICE_TRANSPORT_UNCERTAIN: 503,
  SERVICE_TOKEN_EXCHANGE_FAILED: 502,
  SERVICE_ACCESS_DENIED: 403,
  SERVICE_RESPONSE_TOO_LARGE: 502,
  SERVICE_OAUTH_CONFIGURATION_REQUIRED: 409,
  SERVICE_AUTH_FAILED: 409,
  SERVICE_AUTH_BUSY: 429,
  SERVICE_AUTH_INVALID_GRANT: 409
};

/** Deliver one bounded connector event to the EXISTING automation inbox (OC1);
 * no second event store is created here. Failure to enqueue is reported, not
 * swallowed, and never blocks the service result. The inbox itself validates
 * the owner/project binding and dedupes by (owner, source, event_id). */
function deliverServiceEvent(
  automation: AutomationStore | undefined,
  input: {
    ownerId: string;
    service: string;
    eventType: string;
    eventId: string;
    projectId: string;
    workflowId: string;
    definitionVersion: number;
  }
): { delivered: boolean; reason?: string } {
  if (!automation) return { delivered: false, reason: "AUTOMATION_UNAVAILABLE" };
  if (!input.workflowId || input.definitionVersion < 1)
    return { delivered: false, reason: "WORKFLOW_NOT_BOUND" };
  try {
    // The EXISTING OC1 inbox validates the owner/project binding and dedupes
    // by (owner, source, event_id); no second event store is created here.
    automation.recordEventReceipt({
      owner: input.ownerId,
      project: input.projectId,
      receiptId: `svc-${input.eventId}`,
      source: `google-${input.service}`,
      eventType: input.eventType,
      eventId: input.eventId,
      workflowId: input.workflowId,
      definitionVersion: input.definitionVersion,
      body: {}
    });
    return { delivered: true };
  } catch (error) {
    return {
      delivered: false,
      reason: error instanceof Error ? error.message.slice(0, 120) : "EVENT_REJECTED"
    };
  }
}

export function registerGoogleServiceRoutes(
  app: FastifyInstance,
  service: GoogleMailCalendarService | undefined,
  automation: AutomationStore | undefined,
  origin: string,
  identityFor: (request: FastifyRequest) => IdentityContext
) {
  if (!service) return;
  origin = new URL(origin).origin;
  app.register((routes) => {
    routes.setValidatorCompiler(TypeBoxValidatorCompiler);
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
      const e = error instanceof GoogleServiceError ? error : null;
      const drive = error instanceof DriveStorageError ? error : null;
      const validation = typeof error === "object" && error !== null && "validation" in error;
      const code =
        e?.code ??
        drive?.code ??
        (validation ? "SERVICE_INVALID_REQUEST" : "SERVICE_REQUEST_FAILED");
      void reply.code(STATUS_BY_CODE[code] ?? 500).send({ error: { code } });
    });

    const identity = (request: FastifyRequest): IdentityContext => identityFor(request);

    /** Google redirect landing. State/code travel in the URL fragment (never
     * sent to any server); the panel then POSTs /finish with them. */
    routes.get<{ Querystring: { state?: string; code?: string; error?: string } }>(
      "/api/v1/integrations/google-services/callback",
      {
        schema: {
          querystring: Type.Object({
            state: Type.Optional(Type.String({ maxLength: 64 })),
            code: Type.Optional(Type.String({ maxLength: 2048 })),
            error: Type.Optional(Type.String({ maxLength: 128 }))
          })
        }
      },
      (request, reply) => {
        const query = request.query;
        const target = new URL("/personal-settings", origin);
        const fragment = query.error
          ? `google-services=error:${encodeURIComponent(query.error.slice(0, 64))}`
          : query.state && query.code
            ? `google-services=callback:${encodeURIComponent(query.state)}:${encodeURIComponent(query.code)}`
            : "google-services";
        target.hash = fragment;
        void reply.redirect(target.href, 302);
      }
    );

    routes.get<{ Params: { service: string } }>(
      "/api/v1/integrations/google-services/:service",
      {
        schema: { params: Type.Object({ service: Type.String({ maxLength: 16 }) }) }
      },
      (request, reply) => {
        reply.header("Cache-Control", "no-store");
        return service.view(identity(request).owner_id, request.params.service);
      }
    );

    routes.post<{ Params: { service: string } }>(
      "/api/v1/integrations/google-services/:service/connect",
      {
        schema: { params: Type.Object({ service: Type.String({ maxLength: 16 }) }) }
      },
      (request, reply) => {
        const owner = identity(request);
        const started = service.beginConnect(owner.owner_id, request.params.service);
        void reply.code(201).send({
          authorization_url: started.authorizationUrl,
          state: started.state,
          expires_at: started.expiresAt,
          connection_id: started.connectionId
        });
      }
    );

    routes.post<{
      Params: { service: string };
      Body: { state: string; code: string; connection_id: string };
    }>(
      "/api/v1/integrations/google-services/:service/finish",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          body: Type.Object({
            state: Type.String({ maxLength: 64 }),
            code: Type.String({ maxLength: 2048 }),
            connection_id: Type.String({ maxLength: 64 })
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        const result = await service.finishConnect({
          ownerId: owner.owner_id,
          kind: request.params.service,
          connectionId: request.body.connection_id,
          state: request.body.state,
          code: request.body.code
        });
        return reply.code(200).send(result);
      }
    );

    routes.post<{ Params: { service: string } }>(
      "/api/v1/integrations/google-services/:service/disconnect",
      { schema: { params: Type.Object({ service: Type.String({ maxLength: 16 }) }) } },
      async (request, reply) => {
        const owner = identity(request);
        const result = await service.disconnect(owner.owner_id, request.params.service);
        void automation;
        return reply.code(200).send(result);
      }
    );

    routes.get<{ Params: { service: string } }>(
      "/api/v1/integrations/google-services/:service/mail",
      { schema: { params: Type.Object({ service: Type.String({ maxLength: 16 }) }) } },
      async (request, reply) => {
        const owner = identity(request);
        return reply.code(200).send(await service.readMail(owner.owner_id));
      }
    );

    routes.post<{
      Params: { service: string };
      Body: { to: string; subject: string; body: string; client_request_id: string };
    }>(
      "/api/v1/integrations/google-services/:service/mail/prepare",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          body: Type.Object({
            to: Type.String({ maxLength: 254 }),
            subject: Type.String({ maxLength: 200 }),
            body: Type.String({ maxLength: 20000 }),
            client_request_id: Type.String({ maxLength: 120 })
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        const result = await service.prepareMailSend({
          ownerId: owner.owner_id,
          to: request.body.to,
          subject: request.body.subject,
          body: request.body.body,
          clientRequestId: request.body.client_request_id
        });
        void reply.code(201).send(result);
      }
    );

    routes.post<{
      Params: { service: string };
      Body: { operation_id: string; workflow_id?: string; definition_version?: number };
    }>(
      "/api/v1/integrations/google-services/:service/mail/send",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          body: Type.Object({
            operation_id: Type.String({ maxLength: 64 }),
            workflow_id: Type.Optional(Type.String({ maxLength: 128 })),
            definition_version: Type.Optional(Type.Integer({ minimum: 1 }))
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        const result = await service.executeMailSend({
          ownerId: owner.owner_id,
          operationId: request.body.operation_id
        });
        const event = deliverServiceEvent(automation, {
          ownerId: owner.owner_id,
          service: "gmail",
          eventType: "mail.sent",
          eventId: `mail-${result.message_id ?? request.body.operation_id}`,
          projectId: "owner",
          workflowId: request.body.workflow_id ?? "",
          definitionVersion: request.body.definition_version ?? 0
        });
        return reply.code(200).send({ ...result, event });
      }
    );

    routes.get<{
      Params: { service: string };
      Querystring: { time_min?: string; time_max?: string };
    }>(
      "/api/v1/integrations/google-services/:service/calendar",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          querystring: Type.Object({
            time_min: Type.Optional(Type.String({ maxLength: 40 })),
            time_max: Type.Optional(Type.String({ maxLength: 40 }))
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        const timeMin = request.query.time_min ?? new Date().toISOString();
        const timeMax =
          request.query.time_max ?? new Date(Date.now() + 7 * 86_400_000).toISOString();
        return reply
          .code(200)
          .send(await service.readCalendar(owner.owner_id, { timeMin, timeMax }));
      }
    );

    routes.post<{
      Params: { service: string };
      Body: {
        calendar_id?: string;
        summary: string;
        start: string;
        end: string;
        description?: string;
        client_request_id: string;
      };
    }>(
      "/api/v1/integrations/google-services/:service/calendar/prepare",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          body: Type.Object({
            calendar_id: Type.Optional(Type.String({ maxLength: 120 })),
            summary: Type.String({ maxLength: 200 }),
            start: Type.String({ maxLength: 40 }),
            end: Type.String({ maxLength: 40 }),
            description: Type.Optional(Type.String({ maxLength: 4000 })),
            client_request_id: Type.String({ maxLength: 120 })
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        const result = service.prepareCalendarCreate({
          ownerId: owner.owner_id,
          calendarId: request.body.calendar_id ?? "primary",
          summary: request.body.summary,
          start: request.body.start,
          end: request.body.end,
          description: request.body.description ?? "",
          clientRequestId: request.body.client_request_id
        });
        void reply.code(201).send(result);
      }
    );

    routes.post<{
      Params: { service: string };
      Body: { operation_id: string; workflow_id?: string; definition_version?: number };
    }>(
      "/api/v1/integrations/google-services/:service/calendar/execute",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          body: Type.Object({
            operation_id: Type.String({ maxLength: 64 }),
            workflow_id: Type.Optional(Type.String({ maxLength: 128 })),
            definition_version: Type.Optional(Type.Integer({ minimum: 1 }))
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        const result = await service.executeCalendarCreate({
          ownerId: owner.owner_id,
          operationId: request.body.operation_id
        });
        const event = deliverServiceEvent(automation, {
          ownerId: owner.owner_id,
          service: "calendar",
          eventType: "calendar.event.created",
          eventId: `cal-${result.event_id ?? request.body.operation_id}`,
          projectId: "owner",
          workflowId: request.body.workflow_id ?? "",
          definitionVersion: request.body.definition_version ?? 0
        });
        return reply.code(200).send({ ...result, event });
      }
    );

    routes.post<{
      Params: { service: string };
      Body: {
        event_id: string;
        patch: { summary?: string; start?: string; end?: string; description?: string };
        client_request_id: string;
      };
    }>(
      "/api/v1/integrations/google-services/:service/calendar/correct",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          body: Type.Object({
            event_id: Type.String({ maxLength: 300 }),
            patch: Type.Object({
              summary: Type.Optional(Type.String({ maxLength: 200 })),
              start: Type.Optional(Type.String({ maxLength: 40 })),
              end: Type.Optional(Type.String({ maxLength: 40 })),
              description: Type.Optional(Type.String({ maxLength: 4000 }))
            }),
            client_request_id: Type.String({ maxLength: 120 })
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        const result = await service.correctEvent({
          ownerId: owner.owner_id,
          eventId: request.body.event_id,
          patch: request.body.patch,
          clientRequestId: request.body.client_request_id
        });
        return reply.code(200).send(result);
      }
    );

    routes.get<{
      Params: { service: string };
      Querystring: { operation_id?: string; limit?: string };
    }>(
      "/api/v1/integrations/google-services/:service/operations",
      {
        schema: {
          params: Type.Object({ service: Type.String({ maxLength: 16 }) }),
          querystring: Type.Object({
            operation_id: Type.Optional(Type.String({ maxLength: 64 })),
            limit: Type.Optional(Type.String({ maxLength: 4 }))
          })
        }
      },
      async (request, reply) => {
        const owner = identity(request);
        if (request.query.operation_id) {
          const operation = service.operation(
            owner.owner_id,
            request.params.service,
            request.query.operation_id
          );
          if (!operation)
            return reply.code(404).send({ error: { code: "SERVICE_OPERATION_NOT_FOUND" } });
          return reply.code(200).send({ operation });
        }
        const limit = Number(request.query.limit ?? "20");
        const view = service.view(owner.owner_id, request.params.service);
        return reply
          .code(200)
          .send({ operations: view.journal.slice(0, Number.isFinite(limit) ? limit : 20) });
      }
    );
  });
}
