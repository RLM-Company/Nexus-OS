import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "@cosmora/db";
import {
  GMAIL_SCOPES,
  CALENDAR_SCOPES
} from "../src/cloud-storage/google-mail-calendar-contract.js";
import { GoogleServiceAuthorization } from "../src/cloud-storage/google-mail-calendar-authorization.js";
import { GoogleServiceGrantCipher } from "../src/cloud-storage/google-service-grant-cipher.js";
import { GoogleServiceStore } from "../src/cloud-storage/google-service-store.js";
import { GmailTransport } from "../src/cloud-storage/gmail-transport.js";
import { CalendarTransport } from "../src/cloud-storage/calendar-transport.js";
import { GoogleMailCalendarService } from "../src/cloud-storage/google-mail-calendar-service.js";

const GMAIL_SCOPE_STRING = GMAIL_SCOPES.join(" ");
const CALENDAR_SCOPE_STRING = CALENDAR_SCOPES.join(" ");
const TEST_RECIPIENT = "designated-test@example.test";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const REDIRECT = "https://app.test/api/v1/integrations/google-services/callback";

type Call = { url: string; method: string; body: string | undefined; auth: string | undefined };

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("real Gmail/Calendar service lifecycle", () => {
  let db: ReturnType<typeof openDatabase>;
  let calls: Call[];
  let sendAttempts: number;
  let draftState: "exists" | "gone";
  let failNextSend: boolean;
  let markGoneOnFail: boolean;
  let service: GoogleMailCalendarService;
  let store: GoogleServiceStore;
  let cipher: GoogleServiceGrantCipher;
  let connectingService: "gmail" | "calendar" = "gmail";

  const fakeFetch: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const rawBody: unknown = init?.body;
    const body =
      typeof rawBody === "string"
        ? rawBody
        : rawBody instanceof URLSearchParams
          ? rawBody.toString()
          : undefined;
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    calls.push({ url, method, body, auth });
    if (url === TOKEN_URL) {
      const params = new URLSearchParams(body ?? "");
      const scope = connectingService === "gmail" ? GMAIL_SCOPE_STRING : CALENDAR_SCOPE_STRING;
      if (params.get("grant_type") === "refresh_token")
        return jsonResponse(200, {
          access_token: "refreshed-access",
          expires_in: 3600,
          scope,
          token_type: "Bearer"
        });
      return jsonResponse(200, {
        access_token: "fresh-access",
        refresh_token: "fresh-refresh",
        expires_in: 3600,
        scope,
        token_type: "Bearer"
      });
    }
    if (url === REVOKE_URL) return jsonResponse(200, {});
    if (url.startsWith("https://gmail.googleapis.com")) {
      if (url.endsWith("/profile"))
        return jsonResponse(200, { emailAddress: "owner-a@gmail.test", historyId: "h1" });
      if (url.includes("/messages?") && url.includes("rfc822msgid"))
        return jsonResponse(200, { messages: [{ id: "msg-found" }] });
      if (url.includes("/messages?"))
        return jsonResponse(200, { messages: [{ id: "m1", threadId: "t1" }] });
      if (url.includes("/messages/m1"))
        return jsonResponse(200, {
          id: "m1",
          snippet: "hello",
          payload: { headers: [{ name: "Subject", value: "Test subject" }] }
        });
      if (url.includes("/drafts/send")) {
        sendAttempts += 1;
        if (failNextSend) {
          failNextSend = false;
          if (markGoneOnFail) draftState = "gone";
          throw new TypeError("network lost");
        }
        return jsonResponse(200, { id: `msg-${sendAttempts}` });
      }
      if (url.includes("/drafts/draft-1"))
        return draftState === "exists"
          ? jsonResponse(200, { id: "draft-1" })
          : jsonResponse(404, {});
      if (url.includes("/drafts") && method === "POST")
        return jsonResponse(200, { draft: { id: "draft-1" } });
      return jsonResponse(200, {});
    }
    if (url.startsWith("https://www.googleapis.com/calendar")) {
      if (url.includes("/events?"))
        return jsonResponse(200, { items: [{ id: "event-1", summary: "Проверка" }] });
      if (url.includes("/events/event-1") && method === "PATCH")
        return jsonResponse(200, { id: "event-1", sequence: 2 });
      if (url.includes("/events/event-1"))
        return jsonResponse(200, {
          id: "event-1",
          summary: "Обновлённая проверка",
          start: { dateTime: "2026-11-30T10:00:00Z" },
          end: { dateTime: "2026-11-30T11:00:00Z" },
          sequence: 2
        });
      if (url.endsWith("/events") && method === "POST")
        return jsonResponse(200, { id: "event-1", htmlLink: "https://cal", sequence: 1 });
      if (url.includes("/calendars/"))
        return jsonResponse(200, { id: "primary@example.test", timeZone: "UTC" });
    }
    return jsonResponse(404, {});
  };

  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    calls = [];
    sendAttempts = 0;
    draftState = "exists";
    failNextSend = false;
    markGoneOnFail = false;
    connectingService = "gmail";
    cipher = new GoogleServiceGrantCipher(new Uint8Array(32).fill(9));
    store = new GoogleServiceStore(db.sqlite, cipher);
    service = new GoogleMailCalendarService({
      store,
      authorization: new GoogleServiceAuthorization(
        { clientId: "client-id", clientSecret: "client-secret", redirectUri: REDIRECT },
        fakeFetch
      ),
      cipher,
      gmail: new GmailTransport(fakeFetch),
      calendar: new CalendarTransport(fakeFetch),
      testRecipient: TEST_RECIPIENT,
      request: fakeFetch
    });
  });
  afterEach(() => db.close());

  const connect = async (owner: string, serviceKind: "gmail" | "calendar") => {
    connectingService = serviceKind;
    const started = service.beginConnect(owner, serviceKind);
    calls = [];
    return service.finishConnect({
      ownerId: owner,
      kind: serviceKind,
      connectionId: started.connectionId,
      state: started.state,
      code: "auth-code"
    });
  };

  const expireGrant = (owner: string) => {
    const grant = store.readGrant(owner, "gmail");
    if (!grant) throw new Error("grant expected");
    const expired = { ...grant, expiresAt: Date.now() - 1000 };
    db.sqlite
      .prepare(
        "UPDATE kosmora_service_connections SET grant_ciphertext=? WHERE owner_id=? AND service='gmail'"
      )
      .run(cipher.seal(owner, expired), owner);
  };

  const prepareMail = (owner: string, clientRequestId: string) =>
    service.prepareMailSend({
      ownerId: owner,
      to: TEST_RECIPIENT,
      subject: "Отчёт",
      body: "Итог 19700",
      clientRequestId
    });

  it("connects with minimal scope verification and stores only the encrypted grant", async () => {
    const { identity } = await connect("owner-a", "gmail");
    expect(identity).toBe("owner-a@gmail.test");
    const raw = db.sqlite
      .prepare(
        "SELECT grant_ciphertext FROM kosmora_service_connections WHERE owner_id='owner-a' AND service='gmail'"
      )
      .get() as { grant_ciphertext: string };
    expect(raw.grant_ciphertext).not.toContain("fresh-access");
    expect(raw.grant_ciphertext).not.toContain("fresh-refresh");
    const view = service.view("owner-a", "gmail");
    expect(view.connected).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/token|secret|fresh-access/i);
    expect(calls.some((call) => call.url.endsWith("/profile"))).toBe(true);
  });

  it("refuses a foreign owner and isolates two accounts", async () => {
    await connect("owner-a", "gmail");
    await connect("owner-b", "gmail");
    const a = service.view("owner-a", "gmail");
    const b = service.view("owner-b", "gmail");
    expect(a.connected).toBe(true);
    expect(b.connected).toBe(true);
    expect(a.connection_id).not.toBe(b.connection_id);
    const prepared = await prepareMail("owner-a", "request-foreign-01");
    expect(service.operation("owner-b", "gmail", prepared.operation_id)).toBeNull();
    await expect(
      service.executeMailSend({ ownerId: "owner-b", operationId: prepared.operation_id })
    ).rejects.toMatchObject({ code: "SERVICE_OPERATION_NOT_FOUND" });
  });

  it("sends only to the designated test recipient and refuses everyone else", async () => {
    await connect("owner-a", "gmail");
    await expect(
      service.prepareMailSend({
        ownerId: "owner-a",
        to: "someone-else@example.test",
        subject: "s",
        body: "b",
        clientRequestId: "request-wrong-1"
      })
    ).rejects.toMatchObject({ code: "SERVICE_RECIPIENT_NOT_ALLOWED" });
    const prepared = await prepareMail("owner-a", "request-draft-01");
    expect(prepared.requires_confirmation).toBe(true);
    expect(prepared.draft_id).toBe("draft-1");
    expect(calls.some((call) => call.method === "POST" && call.url.includes("/drafts"))).toBe(true);
    expect(prepared.digest).toMatch(/^[0-9a-f]{64}$/);
    // The reserved operation is journaled with the draft id, awaiting confirmation.
    const operation = service.operation("owner-a", "gmail", prepared.operation_id);
    expect(operation?.state).toBe("reserved");
  });

  it("marks a lost send as uncertain, then reconciles on the confirmed retry", async () => {
    await connect("owner-a", "gmail");
    const prepared = await prepareMail("owner-a", "request-send-001");
    // First send attempt is lost at the network level; the draft still exists.
    failNextSend = true;
    await expect(
      service.executeMailSend({ ownerId: "owner-a", operationId: prepared.operation_id })
    ).rejects.toMatchObject({ code: "SERVICE_TRANSPORT_UNCERTAIN" });
    expect(service.operation("owner-a", "gmail", prepared.operation_id)?.state).toBe("uncertain");
    // Confirmed retry sends exactly once more and completes.
    const first = await service.executeMailSend({
      ownerId: "owner-a",
      operationId: prepared.operation_id
    });
    expect(first.state).toBe("completed");
    expect(first.message_id).toBe("msg-2");
    expect(sendAttempts).toBe(2);
    // Replay of the same confirmed operation returns the same receipt; no second send.
    const replay = await service.executeMailSend({
      ownerId: "owner-a",
      operationId: prepared.operation_id
    });
    expect(replay).toEqual(first);
    expect(sendAttempts).toBe(2);
    const journal = service.view("owner-a", "gmail").journal;
    expect(
      journal.some(
        (entry) => entry.operationId === prepared.operation_id && entry.state === "completed"
      )
    ).toBe(true);
  });

  it("recovers a lost send via rfc822msgid when the draft is already gone", async () => {
    await connect("owner-a", "gmail");
    const prepared = await prepareMail("owner-a", "request-recover1");
    failNextSend = true;
    markGoneOnFail = true; // the send landed; only the response was lost
    const result = await service.executeMailSend({
      ownerId: "owner-a",
      operationId: prepared.operation_id
    });
    expect(result.state).toBe("completed");
    expect(result.message_id).toBe("msg-found");
    expect(service.operation("owner-a", "gmail", prepared.operation_id)?.state).toBe("completed");
  });

  it("refreshes an expired token transparently before the next read", async () => {
    await connect("owner-a", "gmail");
    expireGrant("owner-a");
    calls = [];
    const result = await service.readMail("owner-a");
    expect(result.messages.length).toBe(1);
    expect(calls.some((call) => call.url === TOKEN_URL)).toBe(true);
    expect(calls.some((call) => call.auth === "Bearer refreshed-access")).toBe(true);
  });

  it("delivers calendar events with readback and verified correction", async () => {
    await connect("owner-a", "calendar");
    const prepared = service.prepareCalendarCreate({
      ownerId: "owner-a",
      calendarId: "primary",
      summary: "Тестовое событие",
      start: "2026-11-30T10:00:00Z",
      end: "2026-11-30T11:00:00Z",
      description: "Приёмка",
      clientRequestId: "calendar-req-1"
    });
    expect(prepared.requires_confirmation).toBe(true);
    const created = await service.executeCalendarCreate({
      ownerId: "owner-a",
      operationId: prepared.operation_id
    });
    expect(created.state).toBe("completed");
    expect(created.event_id).toBe("event-1");
    // Double execute replays the same receipt instead of duplicating the event.
    const replay = await service.executeCalendarCreate({
      ownerId: "owner-a",
      operationId: prepared.operation_id
    });
    expect(replay).toEqual(created);
    const corrected = await service.correctEvent({
      ownerId: "owner-a",
      eventId: "event-1",
      patch: { summary: "Обновлённая проверка" },
      clientRequestId: "calendar-req-2"
    });
    expect(corrected.verified).toBe(true);
  });

  it("revokes: provider-side token revocation plus local tombstone keeps the journal", async () => {
    await connect("owner-a", "gmail");
    const prepared = await prepareMail("owner-a", "request-revoke-1");
    calls = [];
    const result = await service.disconnect("owner-a", "gmail");
    expect(result.remote_revoked).toBe(true);
    expect(calls.some((call) => call.url === REVOKE_URL)).toBe(true);
    expect(service.view("owner-a", "gmail").connected).toBe(false);
    await expect(service.readMail("owner-a")).rejects.toMatchObject({
      code: "SERVICE_NOT_CONNECTED"
    });
    // Revocation during an operation: the send can no longer run and nothing was sent.
    await expect(
      service.executeMailSend({ ownerId: "owner-a", operationId: prepared.operation_id })
    ).rejects.toMatchObject({ code: "SERVICE_NOT_CONNECTED" });
    expect(sendAttempts).toBe(0);
    expect(service.view("owner-a", "gmail").journal.length).toBe(1);
  });

  it("fences operations for a privacy-quiesced owner", async () => {
    await connect("owner-a", "gmail");
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('owner-a',1,'deleting','fixture','now','now') ON CONFLICT(owner_id) DO UPDATE SET state=excluded.state,epoch=excluded.epoch"
      )
      .run();
    await expect(service.readMail("owner-a")).rejects.toMatchObject({ code: "OWNER_DATA_FENCED" });
    expect(service.view("owner-a", "gmail").journal).toEqual([]);
  });

  it("migration 0084 applies cleanly and the journal dedupes repeated requests", () => {
    const tables = db.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'kosmora_service%' ORDER BY name"
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((row) => row.name)).toEqual([
      "kosmora_service_connections",
      "kosmora_service_operations"
    ]);
    const first = service.prepareCalendarCreate({
      ownerId: "owner-a",
      calendarId: "primary",
      summary: "Повтор",
      start: "2026-12-01T10:00:00Z",
      end: "2026-12-01T11:00:00Z",
      description: "",
      clientRequestId: "calendar-dedupe1"
    });
    const second = service.prepareCalendarCreate({
      ownerId: "owner-a",
      calendarId: "primary",
      summary: "Повтор",
      start: "2026-12-01T10:00:00Z",
      end: "2026-12-01T11:00:00Z",
      description: "",
      clientRequestId: "calendar-dedupe1"
    });
    expect(second.operation_id).toBe(first.operation_id);
    expect(second.digest).toBe(first.digest);
  });
});
