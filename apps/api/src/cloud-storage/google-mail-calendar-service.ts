import { createHash } from "node:crypto";
import {
  GOOGLE_REVOKE_ENDPOINT,
  GoogleServiceError,
  asServiceKind,
  readBoundedServiceBody,
  type GoogleMailCalendarGrant,
  type GoogleServiceKind
} from "./google-mail-calendar-contract.js";
import type { GoogleServiceAuthorization } from "./google-mail-calendar-authorization.js";
import type { GoogleServiceGrantCipher } from "./google-service-grant-cipher.js";
import type { GoogleServiceStore } from "./google-service-store.js";
import { prepareMailDraft, type PreparedMailDraft } from "./gmail-transport.js";
import { prepareCalendarEvent, type PreparedCalendarEvent } from "./calendar-transport.js";
import type { CalendarTransport } from "./calendar-transport.js";
import type { GmailTransport } from "./gmail-transport.js";

export type GoogleServiceRuntime = {
  store: GoogleServiceStore;
  authorization: GoogleServiceAuthorization;
  cipher: GoogleServiceGrantCipher;
  gmail: GmailTransport;
  calendar: CalendarTransport;
  /** Designated acceptance recipient; mail sends to anyone else are refused. */
  testRecipient: string | null;
  request: typeof fetch;
};

export type ServiceView = {
  service: GoogleServiceKind;
  configured: boolean;
  connected: boolean;
  connection_id: string | null;
  updated_at: string | null;
  journal: Array<{
    operationId: string;
    kind: string;
    summary: string;
    state: string;
    createdAt: string;
    updatedAt: string;
  }>;
};

const GRANT_REFRESH_MARGIN_MS = 60_000;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,63}$/;
const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

type MailContext = {
  to: string;
  subject: string;
  digest: string;
  draft_id: string | null;
};
type CalendarContext = {
  calendar_id: string;
  summary: string;
  start: string;
  end: string;
  description: string;
  digest: string;
};

/**
 * Full real-service lifecycle facade: connect → minimal access → read →
 * prepare → real operation after owner confirmation → journal → revoke.
 * Tokens live only in the encrypted store; responses carry no secrets.
 * Mail sends go ONLY to the designated test recipient. Calendar events are
 * verified by readback and corrected with PATCH on the read-back object.
 */
export class GoogleMailCalendarService {
  readonly #runtime: GoogleServiceRuntime;
  constructor(runtime: GoogleServiceRuntime) {
    this.#runtime = runtime;
    this.#runtime.store.ensureSchema();
  }

  private require(kind: string): GoogleServiceKind {
    const service = asServiceKind(kind);
    if (!service) throw new GoogleServiceError("SERVICE_UNKNOWN");
    return service;
  }

  private async freshGrant(
    ownerId: string,
    service: GoogleServiceKind
  ): Promise<GoogleMailCalendarGrant> {
    const grant = this.#runtime.store.readGrant(ownerId, service);
    if (!grant) throw new GoogleServiceError("SERVICE_NOT_CONNECTED");
    if (grant.expiresAt - GRANT_REFRESH_MARGIN_MS > Date.now()) return grant;
    return this.refreshGrant(ownerId, service, grant);
  }

  private async refreshGrant(
    ownerId: string,
    service: GoogleServiceKind,
    grant: GoogleMailCalendarGrant
  ): Promise<GoogleMailCalendarGrant> {
    const version = this.#runtime.store.currentGrantVersion(ownerId, service);
    if (version === null) throw new GoogleServiceError("SERVICE_NOT_CONNECTED");
    try {
      const refreshed = await this.#runtime.authorization.refresh(grant);
      this.#runtime.store.refreshGrant({
        ownerId,
        service,
        expectedVersion: version,
        grant: refreshed
      });
      return refreshed;
    } catch (error) {
      if (error instanceof GoogleServiceError && error.code === "SERVICE_AUTH_REQUIRED")
        throw error;
      throw new GoogleServiceError("SERVICE_TOKEN_EXCHANGE_FAILED");
    }
  }

  private async withGrant<T>(
    ownerId: string,
    service: GoogleServiceKind,
    call: (grant: GoogleMailCalendarGrant) => Promise<T>
  ): Promise<T> {
    const grant = await this.freshGrant(ownerId, service);
    try {
      return await call(grant);
    } catch (error) {
      if (!(error instanceof GoogleServiceError) || error.code !== "SERVICE_TOKEN_EXPIRED")
        throw error;
      const refreshed = await this.refreshGrant(ownerId, service, grant);
      return await call(refreshed);
    }
  }

  view(ownerId: string, kind: string): ServiceView {
    const service = this.require(kind);
    const status = this.#runtime.store.status(ownerId, service);
    return {
      service,
      configured: true,
      connected: status.connected,
      connection_id: status.connection_id,
      updated_at: status.updated_at,
      journal: this.#runtime.store.listOperations(ownerId, service)
    };
  }

  // ---- Lifecycle: connect → minimal access → ... → revoke ----

  beginConnect(
    ownerId: string,
    kind: string
  ): { authorizationUrl: string; state: string; expiresAt: number; connectionId: string } {
    const service = this.require(kind);
    const ticket = this.#runtime.store.beginConnect(ownerId, service);
    const session = `${ownerId}\0${ticket.connectionId}`;
    const start = this.#runtime.authorization.begin(service, ownerId, session);
    return {
      authorizationUrl: start.authorizationUrl,
      state: new URL(start.authorizationUrl).searchParams.get("state")!,
      expiresAt: start.expiresAt,
      connectionId: ticket.connectionId
    };
  }

  cancelConnect(ownerId: string, kind: string, connectionId: string, state: string): void {
    const service = this.require(kind);
    if (!/^[A-Za-z0-9_-]{43}$/.test(state)) throw new GoogleServiceError("SERVICE_AUTH_FAILED");
    this.#runtime.authorization.cancel(ownerId, `${ownerId}\0${connectionId}`, service, state);
  }

  async finishConnect(input: {
    ownerId: string;
    kind: string;
    connectionId: string;
    state: string;
    code: string;
  }): Promise<{ identity: string | null }> {
    const service = this.require(input.kind);
    const grant = await this.#runtime.authorization.finish({
      service,
      ownerId: input.ownerId,
      sessionId: `${input.ownerId}\0${input.connectionId}`,
      state: input.state,
      code: input.code
    });
    // Minimal access verification BEFORE persisting the grant.
    const identity =
      service === "gmail"
        ? (await this.#runtime.gmail.profile(grant)).emailAddress
        : (await this.#runtime.calendar.calendar(grant, "primary")).id;
    this.#runtime.store.finishConnect({
      ownerId: input.ownerId,
      service,
      connectionId: input.connectionId,
      grant
    });
    return { identity };
  }

  /** Provider-side token revocation, then the local tombstone. A failed
   * provider revoke stays honest: the local grant is dropped regardless. */
  async disconnect(ownerId: string, kind: string): Promise<{ remote_revoked: boolean }> {
    const service = this.require(kind);
    let remoteRevoked = false;
    const grant = this.#runtime.store.readGrant(ownerId, service);
    if (grant) {
      try {
        const response = await this.#runtime.request(GOOGLE_REVOKE_ENDPOINT, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: grant.accessToken })
        });
        await response.body?.cancel();
        remoteRevoked = response.ok;
      } catch {
        remoteRevoked = false;
      }
    }
    this.#runtime.store.disconnect(ownerId, service);
    return { remote_revoked: remoteRevoked };
  }

  // ---- Reads (minimal access) ----

  async readMail(
    ownerId: string
  ): Promise<{ messages: Array<{ id: string; subject: string | null; snippet: string | null }> }> {
    return this.withGrant(ownerId, "gmail", async (grant) => {
      const list = await this.#runtime.gmail.listMessages(grant, 10);
      const messages = [];
      for (const item of list) messages.push(await this.#runtime.gmail.getMessage(grant, item.id));
      return { messages };
    });
  }

  async readCalendar(
    ownerId: string,
    input: { timeMin: string; timeMax: string }
  ): Promise<{
    calendar: string;
    events: Array<{ id: string; summary: string | null; start: string | null; end: string | null }>;
  }> {
    if (!RFC3339.test(input.timeMin) || !RFC3339.test(input.timeMax))
      throw new GoogleServiceError("SERVICE_INVALID_REQUEST");
    return this.withGrant(ownerId, "calendar", async (grant) => {
      const calendar = await this.#runtime.calendar.calendar(grant, "primary");
      const query = new URLSearchParams({
        timeMin: input.timeMin,
        timeMax: input.timeMax,
        maxResults: "10",
        singleEvents: "true",
        orderBy: "startTime"
      });
      const response = await this.#runtime.request(
        `https://www.googleapis.com/calendar/v3/calendars/primary/events?${query}`,
        {
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
          headers: { Authorization: `Bearer ${grant.accessToken}` }
        }
      );
      if (response.status === 401) throw new GoogleServiceError("SERVICE_TOKEN_EXPIRED");
      if (!response.ok) throw new GoogleServiceError("SERVICE_REMOTE_REJECTED");
      const data: unknown = JSON.parse((await readBoundedServiceBody(response)).toString("utf8"));
      const items = (data as { items?: unknown }).items;
      const events = Array.isArray(items) ? items.slice(0, 10) : [];
      return {
        calendar: calendar.id,
        events: events.map((item) => {
          const event = item as {
            id?: unknown;
            summary?: unknown;
            start?: { dateTime?: unknown };
            end?: { dateTime?: unknown };
          };
          if (typeof event.id !== "string") throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
          return {
            id: event.id,
            summary: typeof event.summary === "string" ? event.summary.slice(0, 200) : null,
            start: typeof event.start?.dateTime === "string" ? event.start.dateTime : null,
            end: typeof event.end?.dateTime === "string" ? event.end.dateTime : null
          };
        })
      };
    });
  }

  // ---- Mail: real draft → confirmed send → journal ----

  /** Creates the REAL draft (a reversible mailbox change) and journals the
   * operation as reserved. Send happens only after explicit confirmation. */
  async prepareMailSend(input: {
    ownerId: string;
    to: string;
    subject: string;
    body: string;
    clientRequestId: string;
  }): Promise<{
    operation_id: string;
    draft_id: string;
    digest: string;
    requires_confirmation: true;
  }> {
    if (!this.#runtime.testRecipient || !EMAIL.test(this.#runtime.testRecipient))
      throw new GoogleServiceError("SERVICE_RECIPIENT_NOT_CONFIGURED");
    if (input.to.trim().toLowerCase() !== this.#runtime.testRecipient.toLowerCase())
      throw new GoogleServiceError("SERVICE_RECIPIENT_NOT_ALLOWED");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{3,118}$/.test(input.clientRequestId))
      throw new GoogleServiceError("SERVICE_INVALID_REQUEST");
    const reservation = this.#runtime.store.reserveOperation({
      ownerId: input.ownerId,
      service: "gmail",
      clientRequestId: input.clientRequestId,
      kind: "mail.send",
      summary: "Draft to designated test recipient",
      context: null
    });
    if (reservation.state !== "reserved") {
      const existing = reservation.result as MailContext | null;
      if (!existing?.draft_id) throw new GoogleServiceError("SERVICE_OPERATION_INCOMPLETE");
      return {
        operation_id: reservation.operationId,
        draft_id: existing.draft_id,
        digest: existing.digest,
        requires_confirmation: true
      };
    }
    const prepared: PreparedMailDraft = prepareMailDraft({
      to: input.to,
      subject: input.subject,
      body: input.body,
      operationId: reservation.operationId
    });
    const draftId = await this.withGrant(input.ownerId, "gmail", (grant) =>
      this.#runtime.gmail.createDraft(grant, prepared)
    );
    const context: MailContext = {
      to: prepared.to,
      subject: prepared.subject,
      digest: prepared.digest,
      draft_id: draftId
    };
    this.#runtime.store.recordOperationContext({
      ownerId: input.ownerId,
      service: "gmail",
      operationId: reservation.operationId,
      context
    });
    return {
      operation_id: reservation.operationId,
      draft_id: draftId,
      digest: prepared.digest,
      requires_confirmation: true
    };
  }

  /** Confirmed real send: idempotent by operation, lost-response recovery via
   * draft state + rfc822msgid lookup, journal updated with the outcome. */
  async executeMailSend(input: { ownerId: string; operationId: string }): Promise<{
    state: "completed" | "uncertain";
    message_id: string | null;
  }> {
    const operation = this.#runtime.store.operation(input.ownerId, "gmail", input.operationId);
    if (!operation || operation.kind !== "mail.send")
      throw new GoogleServiceError("SERVICE_OPERATION_NOT_FOUND");
    if (operation.state === "completed") {
      const result = operation.result as { message_id?: string } | null;
      return { state: "completed", message_id: result?.message_id ?? null };
    }
    if (operation.state === "failed") throw new GoogleServiceError("SERVICE_OPERATION_FAILED");
    const context = operation.result as MailContext | null;
    const draftId = context?.draft_id;
    if (!draftId) throw new GoogleServiceError("SERVICE_OPERATION_NOT_READY");
    try {
      const messageId = await this.withGrant(input.ownerId, "gmail", (grant) =>
        this.#runtime.gmail.sendDraft(grant, draftId)
      );
      this.#runtime.store.completeOperation({
        ownerId: input.ownerId,
        service: "gmail",
        operationId: input.operationId,
        state: "completed",
        result: { message_id: messageId, sent_to: context?.to, subject: context?.subject }
      });
      return { state: "completed", message_id: messageId };
    } catch (error) {
      // Definitive refusals (no connection, expired/revoked access, fenced owner,
      // provider rejection) propagate honestly; only a lost network outcome is uncertain.
      if (error instanceof GoogleServiceError && error.code !== "SERVICE_TRANSPORT_UNCERTAIN")
        throw error;
      // Lost response: is the draft still there? Gone → the send likely landed.
      const draftStillExists = await this.withGrant(input.ownerId, "gmail", (grant) =>
        this.#runtime.gmail.draftExists(grant, draftId)
      ).catch(() => null);
      if (draftStillExists === false) {
        const found = await this.withGrant(input.ownerId, "gmail", (grant) =>
          this.#runtime.gmail.findSentByMessageId(
            grant,
            `<${input.operationId}@kosmora.operations>`
          )
        ).catch(() => null);
        if (found) {
          this.#runtime.store.completeOperation({
            ownerId: input.ownerId,
            service: "gmail",
            operationId: input.operationId,
            state: "completed",
            result: { message_id: found, recovered: true, sent_to: context?.to }
          });
          return { state: "completed", message_id: found };
        }
      }
      this.#runtime.store.completeOperation({
        ownerId: input.ownerId,
        service: "gmail",
        operationId: input.operationId,
        state: "uncertain",
        result: context
      });
      throw new GoogleServiceError("SERVICE_TRANSPORT_UNCERTAIN");
    }
  }

  // ---- Calendar: prepare (local) → confirmed create → readback → correction ----

  /** Local-only preparation; nothing touches the provider yet. */
  prepareCalendarCreate(input: {
    ownerId: string;
    calendarId: string;
    summary: string;
    start: string;
    end: string;
    description: string;
    clientRequestId: string;
  }): { operation_id: string; digest: string; requires_confirmation: true; state: "reserved" } {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{3,118}$/.test(input.clientRequestId))
      throw new GoogleServiceError("SERVICE_INVALID_REQUEST");
    const prepared: PreparedCalendarEvent = prepareCalendarEvent({
      calendarId: input.calendarId,
      summary: input.summary,
      start: input.start,
      end: input.end,
      description: input.description
    });
    const reservation = this.#runtime.store.reserveOperation({
      ownerId: input.ownerId,
      service: "calendar",
      clientRequestId: input.clientRequestId,
      kind: "calendar.create",
      summary: `Event "${prepared.summary.slice(0, 80)}"`,
      context: {
        calendar_id: prepared.calendarId,
        summary: prepared.summary,
        start: prepared.start,
        end: prepared.end,
        description: prepared.description,
        digest: prepared.digest
      } satisfies CalendarContext
    });
    if (reservation.state !== "reserved")
      throw new GoogleServiceError("SERVICE_OPERATION_ALREADY_RESERVATED");
    return {
      operation_id: reservation.operationId,
      digest: prepared.digest,
      requires_confirmation: true,
      state: "reserved"
    };
  }

  /** Confirmed real creation from the reviewed, journaled context. */
  async executeCalendarCreate(input: { ownerId: string; operationId: string }): Promise<{
    state: "completed" | "uncertain";
    event_id: string | null;
  }> {
    const operation = this.#runtime.store.operation(input.ownerId, "calendar", input.operationId);
    if (!operation || operation.kind !== "calendar.create")
      throw new GoogleServiceError("SERVICE_OPERATION_NOT_FOUND");
    if (operation.state === "completed") {
      const result = operation.result as { event_id?: string } | null;
      return { state: "completed", event_id: result?.event_id ?? null };
    }
    if (operation.state === "failed") throw new GoogleServiceError("SERVICE_OPERATION_FAILED");
    const context = operation.result as CalendarContext | null;
    if (!context?.summary || !context.start || !context.end)
      throw new GoogleServiceError("SERVICE_OPERATION_NOT_READY");
    try {
      const created = await this.withGrant(input.ownerId, "calendar", (grant) =>
        this.#runtime.calendar.createEvent(grant, {
          calendarId: context.calendar_id || "primary",
          summary: context.summary,
          start: context.start,
          end: context.end,
          description: context.description,
          digest: context.digest
        })
      );
      this.#runtime.store.completeOperation({
        ownerId: input.ownerId,
        service: "calendar",
        operationId: input.operationId,
        state: "completed",
        result: { event_id: created.id, digest: context.digest }
      });
      return { state: "completed", event_id: created.id };
    } catch (error) {
      // Definitive refusals propagate; only a lost network outcome is uncertain.
      if (error instanceof GoogleServiceError && error.code !== "SERVICE_TRANSPORT_UNCERTAIN")
        throw error;
      this.#runtime.store.completeOperation({
        ownerId: input.ownerId,
        service: "calendar",
        operationId: input.operationId,
        state: "uncertain",
        result: context
      });
      throw new GoogleServiceError("SERVICE_TRANSPORT_UNCERTAIN");
    }
  }

  /** Readback of an existing event; basis for a reviewed correction. */
  async readEvent(ownerId: string, eventId: string) {
    if (!/^[A-Za-z0-9_-]{5,300}$/.test(eventId)) throw new GoogleServiceError("SERVICE_INVALID_ID");
    return this.withGrant(ownerId, "calendar", (grant) =>
      this.#runtime.calendar.getEvent(grant, "primary", eventId)
    );
  }

  /** Reviewed correction: PATCH the read-back object, verify by second readback. */
  async correctEvent(input: {
    ownerId: string;
    eventId: string;
    patch: { summary?: string; start?: string; end?: string; description?: string };
    clientRequestId: string;
  }): Promise<{ operation_id: string; verified: boolean; event: unknown }> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{3,118}$/.test(input.clientRequestId))
      throw new GoogleServiceError("SERVICE_INVALID_REQUEST");
    if (!/^[A-Za-z0-9_-]{5,300}$/.test(input.eventId))
      throw new GoogleServiceError("SERVICE_INVALID_ID");
    if (input.patch.summary !== undefined) {
      const summary = input.patch.summary.trim();
      if (!summary || summary.length > 200) throw new GoogleServiceError("SERVICE_INVALID_SUBJECT");
    }
    if (
      (input.patch.start !== undefined && !RFC3339.test(input.patch.start)) ||
      (input.patch.end !== undefined && !RFC3339.test(input.patch.end))
    )
      throw new GoogleServiceError("SERVICE_INVALID_EVENT_TIME");
    const current = await this.readEvent(input.ownerId, input.eventId);
    const reservation = this.#runtime.store.reserveOperation({
      ownerId: input.ownerId,
      service: "calendar",
      clientRequestId: input.clientRequestId,
      kind: "calendar.correct",
      summary: `Correct event ${input.eventId}`,
      context: {
        event_id: input.eventId,
        patch: input.patch,
        seen_sequence: current.sequence,
        digest: createHash("sha256")
          .update(JSON.stringify({ eventId: input.eventId, patch: input.patch }))
          .digest("hex")
      }
    });
    if (reservation.state !== "reserved")
      throw new GoogleServiceError("SERVICE_OPERATION_ALREADY_RESERVATED");
    await this.withGrant(input.ownerId, "calendar", (grant) =>
      this.#runtime.calendar.patchEvent(grant, "primary", input.eventId, input.patch)
    );
    const event = await this.readEvent(input.ownerId, input.eventId);
    const verified =
      (input.patch.summary === undefined || event.summary === input.patch.summary.trim()) &&
      (input.patch.start === undefined || event.start === input.patch.start) &&
      (input.patch.end === undefined || event.end === input.patch.end);
    this.#runtime.store.completeOperation({
      ownerId: input.ownerId,
      service: "calendar",
      operationId: reservation.operationId,
      state: "completed",
      result: { event_id: input.eventId, verified }
    });
    return { operation_id: reservation.operationId, verified, event };
  }

  operation(ownerId: string, kind: string, operationId: string) {
    return this.#runtime.store.operation(ownerId, this.require(kind), operationId);
  }
}
