import { createHash } from "node:crypto";
import {
  CALENDAR_API_ORIGIN,
  GoogleServiceError,
  readBoundedServiceBody,
  type GoogleMailCalendarGrant
} from "./google-mail-calendar-contract.js";

export type PreparedCalendarEvent = {
  calendarId: string;
  summary: string;
  start: string;
  end: string;
  description: string;
  /** sha256 over the canonical request payload. */
  digest: string;
};

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const CALENDAR_ID = /^[A-Za-z0-9.@_+-]{1,120}$/;

/** Build a bounded, canonical create-event payload for review. */
export function prepareCalendarEvent(input: {
  calendarId: string;
  summary: string;
  start: string;
  end: string;
  description: string;
}): PreparedCalendarEvent {
  const calendarId = input.calendarId.trim() || "primary";
  const summary = input.summary.replace(/[\r\n]+/g, " ").trim();
  const description = input.description.replace(/\r\n/g, "\n").trim();
  if (!CALENDAR_ID.test(calendarId)) throw new GoogleServiceError("SERVICE_INVALID_ID");
  if (!summary || summary.length > 200) throw new GoogleServiceError("SERVICE_INVALID_SUBJECT");
  if (description.length > 4000) throw new GoogleServiceError("SERVICE_INVALID_BODY");
  if (!RFC3339.test(input.start) || !RFC3339.test(input.end))
    throw new GoogleServiceError("SERVICE_INVALID_EVENT_TIME");
  if (Date.parse(input.end) <= Date.parse(input.start))
    throw new GoogleServiceError("SERVICE_INVALID_EVENT_TIME");
  return {
    calendarId,
    summary,
    start: input.start,
    end: input.end,
    description,
    digest: createHash("sha256")
      .update(
        JSON.stringify({ calendarId, summary, start: input.start, end: input.end, description })
      )
      .digest("hex")
  };
}

/**
 * Real Calendar API v3 client: bounded reads, typed errors, redirect:"error",
 * 20s timeout. Event updates are PATCH on a known etag-free object version
 * carried by the caller (readback first, then correction).
 */
export class CalendarTransport {
  readonly #request: typeof fetch;
  constructor(request: typeof fetch = fetch) {
    this.#request = request;
  }

  private async call(
    grant: GoogleMailCalendarGrant,
    path: string,
    init?: { method?: string; body?: string }
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.#request(`${CALENDAR_API_ORIGIN}${path}`, {
        method: init?.method ?? "GET",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: {
          Authorization: `Bearer ${grant.accessToken}`,
          ...(init?.body ? { "Content-Type": "application/json" } : {})
        },
        ...(init?.body ? { body: init.body } : {})
      });
    } catch {
      throw new GoogleServiceError("SERVICE_TRANSPORT_UNCERTAIN");
    }
    if (response.status === 401) {
      await response.body?.cancel();
      throw new GoogleServiceError("SERVICE_TOKEN_EXPIRED");
    }
    if (response.status === 403) {
      await response.body?.cancel();
      throw new GoogleServiceError("SERVICE_ACCESS_DENIED");
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new GoogleServiceError("SERVICE_REMOTE_REJECTED");
    }
    const data: unknown = JSON.parse((await readBoundedServiceBody(response)).toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return data as Record<string, unknown>;
  }

  /** Minimal access verification: read the primary calendar metadata. */
  async calendar(
    grant: GoogleMailCalendarGrant,
    calendarId = "primary"
  ): Promise<{ id: string; timeZone: string | null }> {
    if (!CALENDAR_ID.test(calendarId)) throw new GoogleServiceError("SERVICE_INVALID_ID");
    const data = await this.call(grant, `/calendar/v3/calendars/${encodeURIComponent(calendarId)}`);
    if (typeof data.id !== "string" || !data.id)
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return {
      id: data.id,
      timeZone: typeof data.timeZone === "string" ? data.timeZone : null
    };
  }

  async createEvent(
    grant: GoogleMailCalendarGrant,
    prepared: PreparedCalendarEvent
  ): Promise<{ id: string; htmlLink: string | null; sequence: number | null }> {
    const data = await this.call(
      grant,
      `/calendar/v3/calendars/${encodeURIComponent(prepared.calendarId)}/events`,
      {
        method: "POST",
        body: JSON.stringify({
          summary: prepared.summary,
          description: prepared.description || undefined,
          start: { dateTime: prepared.start },
          end: { dateTime: prepared.end }
        })
      }
    );
    if (typeof data.id !== "string" || !/^[A-Za-z0-9_-]{5,300}$/.test(data.id))
      throw new GoogleServiceError("SERVICE_REMOTE_INVALID");
    return {
      id: data.id,
      htmlLink: typeof data.htmlLink === "string" ? data.htmlLink : null,
      sequence: typeof data.sequence === "number" ? data.sequence : null
    };
  }

  /** Readback: bounded event view used for verification and correction planning. */
  async getEvent(
    grant: GoogleMailCalendarGrant,
    calendarId: string,
    eventId: string
  ): Promise<{
    id: string;
    summary: string | null;
    start: string | null;
    end: string | null;
    sequence: number | null;
  }> {
    if (!CALENDAR_ID.test(calendarId)) throw new GoogleServiceError("SERVICE_INVALID_ID");
    if (!/^[A-Za-z0-9_-]{5,300}$/.test(eventId)) throw new GoogleServiceError("SERVICE_INVALID_ID");
    const data = await this.call(
      grant,
      `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
    );
    const start = data.start as { dateTime?: unknown } | undefined;
    const end = data.end as { dateTime?: unknown } | undefined;
    return {
      id: typeof data.id === "string" ? data.id : eventId,
      summary: typeof data.summary === "string" ? data.summary.slice(0, 200) : null,
      start: typeof start?.dateTime === "string" ? start.dateTime : null,
      end: typeof end?.dateTime === "string" ? end.dateTime : null,
      sequence: typeof data.sequence === "number" ? data.sequence : null
    };
  }

  /** Correction: PATCH only the provided fields. */
  async patchEvent(
    grant: GoogleMailCalendarGrant,
    calendarId: string,
    eventId: string,
    patch: { summary?: string; start?: string; end?: string; description?: string }
  ): Promise<{ sequence: number | null }> {
    if (!CALENDAR_ID.test(calendarId)) throw new GoogleServiceError("SERVICE_INVALID_ID");
    if (!/^[A-Za-z0-9_-]{5,300}$/.test(eventId)) throw new GoogleServiceError("SERVICE_INVALID_ID");
    if (patch.summary !== undefined) {
      const summary = patch.summary.replace(/[\r\n]+/g, " ").trim();
      if (!summary || summary.length > 200) throw new GoogleServiceError("SERVICE_INVALID_SUBJECT");
    }
    if (
      (patch.start !== undefined && !RFC3339.test(patch.start)) ||
      (patch.end !== undefined && !RFC3339.test(patch.end))
    )
      throw new GoogleServiceError("SERVICE_INVALID_EVENT_TIME");
    const body: Record<string, unknown> = {};
    if (patch.summary !== undefined) body.summary = patch.summary.trim();
    if (patch.description !== undefined) body.description = patch.description;
    if (patch.start !== undefined) body.start = { dateTime: patch.start };
    if (patch.end !== undefined) body.end = { dateTime: patch.end };
    if (Object.keys(body).length === 0) throw new GoogleServiceError("SERVICE_INVALID_REQUEST");
    const data = await this.call(
      grant,
      `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
      { method: "PATCH", body: JSON.stringify(body) }
    );
    return { sequence: typeof data.sequence === "number" ? data.sequence : null };
  }
}
