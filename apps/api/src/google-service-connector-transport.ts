import type { ConnectorTransport } from "@cosmora/tool-runtime";
import type { GoogleMailCalendarService } from "./cloud-storage/google-mail-calendar-service.js";

type SendInput = { operation_id?: unknown };
type CalendarReadInput = { time_min?: unknown; time_max?: unknown };

/**
 * Bind the real Gmail/Calendar descriptors to the existing service runtime.
 * Secrets stay inside the service (encrypted store); the transport only calls
 * already-audited service methods with the actor id supplied by the guarded
 * runtime. Confirmation, idempotency and replay are inherited from the runtime.
 */
export function googleServiceConnectorTransports(service: GoogleMailCalendarService | undefined): {
  gmail_read_messages: ConnectorTransport;
  gmail_send_message: ConnectorTransport;
  calendar_read_events: ConnectorTransport;
  calendar_create_event: ConnectorTransport;
} {
  return {
    gmail_read_messages: {
      async execute(_input, context) {
        if (!service) return { state: "not_connected", messages: [] };
        return service.readMail(context.actorId);
      }
    },
    gmail_send_message: {
      async execute(input, context) {
        if (!service) return { state: "not_connected" };
        const value = input as SendInput;
        if (typeof value.operation_id !== "string" || !value.operation_id)
          return { status: "INVALID_INPUT" };
        return service.executeMailSend({
          ownerId: context.actorId,
          operationId: value.operation_id
        });
      }
    },
    calendar_read_events: {
      async execute(input, context) {
        if (!service) return { state: "not_connected", events: [] };
        const value = input as CalendarReadInput;
        const timeMin =
          typeof value.time_min === "string" ? value.time_min : new Date().toISOString();
        const timeMax =
          typeof value.time_max === "string"
            ? value.time_max
            : new Date(Date.now() + 7 * 86_400_000).toISOString();
        return service.readCalendar(context.actorId, { timeMin, timeMax });
      }
    },
    calendar_create_event: {
      async execute(input, context) {
        if (!service) return { state: "not_connected" };
        const value = input as SendInput;
        if (typeof value.operation_id !== "string" || !value.operation_id)
          return { status: "INVALID_INPUT" };
        return service.executeCalendarCreate({
          ownerId: context.actorId,
          operationId: value.operation_id
        });
      }
    }
  };
}
