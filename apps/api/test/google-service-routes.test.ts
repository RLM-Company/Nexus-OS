import { loadServerConfig } from "@cosmora/config";
import { IdentityStore, openDatabase, PolicyStore, runMigrations } from "@cosmora/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { configuredGoogleServices } from "../src/cloud-storage/google-services-runtime.js";
import type { GoogleMailCalendarService } from "../src/cloud-storage/google-mail-calendar-service.js";
import { BearerSessionIdentityResolver } from "../src/identity.js";
import {
  GMAIL_SCOPES,
  CALENDAR_SCOPES
} from "../src/cloud-storage/google-mail-calendar-contract.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GMAIL_SCOPE_STRING = GMAIL_SCOPES.join(" ");
const CALENDAR_SCOPE_STRING = CALENDAR_SCOPES.join(" ");
const TEST_RECIPIENT = "designated-test@example.test";
const SERVICE_ORIGIN = "https://app.test";

type InjectResponse = Awaited<ReturnType<ReturnType<typeof buildApp>["inject"]>>;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

describe("Google service integration routes (real lifecycle over HTTP)", () => {
  let database: ReturnType<typeof openDatabase>;
  let identities: IdentityStore;
  let tokenA: string;
  let tokenB: string;
  let failSend: boolean;
  let connectingService: "gmail" | "calendar" = "gmail";
  let app: Awaited<ReturnType<typeof buildApp>>;

  const fakeFetch: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const rawBody: unknown = init?.body;
    const bodyText: string | undefined =
      typeof rawBody === "string"
        ? rawBody
        : rawBody instanceof URLSearchParams
          ? rawBody.toString()
          : undefined;
    void bodyText;
    if (url === TOKEN_URL) {
      const scope = connectingService === "gmail" ? GMAIL_SCOPE_STRING : CALENDAR_SCOPE_STRING;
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
      if (url.includes("/messages?"))
        return jsonResponse(200, { messages: [{ id: "m1", threadId: "t1" }] });
      if (url.includes("/messages/m1"))
        return jsonResponse(200, {
          id: "m1",
          snippet: "hello",
          payload: { headers: [{ name: "Subject", value: "Test subject" }] }
        });
      if (url.includes("/drafts/send")) {
        if (failSend) {
          failSend = false;
          throw new TypeError("network lost");
        }
        return jsonResponse(200, { id: "msg-1" });
      }
      if (url.includes("/drafts/draft-1")) return jsonResponse(200, { id: "draft-1" });
      if (url.includes("/drafts") && method === "POST")
        return jsonResponse(200, { draft: { id: "draft-1" } });
      return jsonResponse(200, {});
    }
    if (url.startsWith("https://www.googleapis.com/calendar")) {
      if (url.includes("/events?")) return jsonResponse(200, { items: [] });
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
        return jsonResponse(200, { id: "event-1", sequence: 1 });
      if (url.includes("/calendars/"))
        return jsonResponse(200, { id: "primary@example.test", timeZone: "UTC" });
    }
    return jsonResponse(404, {});
  };

  const buildServiceApp = (): GoogleMailCalendarService | null =>
    // The same assembly path the server uses, with the mocked fetch injected.
    configuredGoogleServices(
      database.sqlite,
      SERVICE_ORIGIN,
      {
        KOSMORA_GOOGLE_SERVICES_ENABLED: "1",
        KOSMORA_GOOGLE_SERVICES_CLIENT_ID: "client-id",
        KOSMORA_GOOGLE_SERVICES_CLIENT_SECRET: "client-secret",
        KOSMORA_SERVICES_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
        KOSMORA_SERVICES_TEST_RECIPIENT: TEST_RECIPIENT
      },
      fakeFetch
    );

  const inject = async (
    method: "GET" | "POST",
    url: string,
    payload?: Record<string, unknown>,
    token: string = tokenA
  ): Promise<InjectResponse> => {
    const response = await app.inject({
      method,
      url,
      headers: {
        authorization: `Bearer ${token}`,
        ...(method === "POST" ? { origin: SERVICE_ORIGIN } : {})
      },
      ...(payload === undefined ? {} : { payload })
    });
    return response;
  };

  beforeEach(async () => {
    database = openDatabase(":memory:");
    await runMigrations(database);
    identities = new IdentityStore(database.sqlite);
    identities.registerActor("owner-a", "actor-a", "owner");
    identities.registerActor("owner-b", "actor-b", "owner");
    tokenA = identities.issueSession({
      ownerId: "owner-a",
      actorId: "actor-a",
      assurance: "single_factor",
      ttlMs: 60_000
    }).token;
    tokenB = identities.issueSession({
      ownerId: "owner-b",
      actorId: "actor-b",
      assurance: "single_factor",
      ttlMs: 60_000
    }).token;
    failSend = false;
    connectingService = "gmail";
    const service = buildServiceApp();
    app = buildApp({
      config: loadServerConfig({
        NODE_ENV: "test",
        WEB_ORIGIN: SERVICE_ORIGIN
      }),
      database,
      policyStore: new PolicyStore(database.sqlite),
      identityStore: identities,
      identityResolver: new BearerSessionIdentityResolver(identities),
      ...(service === null ? {} : { googleServices: service })
    });
  });
  afterEach(async () => {
    await app.close();
    database.close();
  });

  const connect = async (kind: "gmail" | "calendar") => {
    connectingService = kind;
    const started = await inject(
      "POST",
      `/api/v1/integrations/google-services/${kind}/connect`,
      {}
    );
    expect(started.statusCode).toBe(201);
    const body = started.json<{
      authorization_url: string;
      state: string;
      connection_id: string;
    }>();
    expect(body.authorization_url).toContain("accounts.google.com");
    const finished = await inject("POST", `/api/v1/integrations/google-services/${kind}/finish`, {
      state: body.state,
      code: "auth-code",
      connection_id: body.connection_id
    });
    expect(finished.statusCode).toBe(200);
    return finished.json<{ identity: string | null }>();
  };

  it("keeps the catalog honest and connects Gmail with minimal access", async () => {
    const status = await inject("GET", "/api/v1/integrations/status");
    expect(status.statusCode).toBe(200);
    const ids = status
      .json<{ connectors: Array<{ id: string; transport_wired: boolean }> }>()
      .connectors.map((item: { id: string }) => item.id)
      .sort();
    expect(ids).toContain("google-gmail");
    expect(ids).toContain("google-calendar");
    const identity = await connect("gmail");
    expect(identity.identity).toBe("owner-a@gmail.test");
    const view = await inject("GET", "/api/v1/integrations/google-services/gmail");
    expect(view.statusCode).toBe(200);
    expect(view.body).not.toMatch(/token|secret|fresh-access/i);
    expect(view.json<{ connected: boolean }>().connected).toBe(true);
  });

  it("rejects cross-origin writes and foreign-owner access", async () => {
    await connect("gmail");
    const foreign = await inject(
      "GET",
      "/api/v1/integrations/google-services/gmail/mail",
      undefined,
      tokenB
    );
    // owner-b never connected: honest not-connected refusal, not owner-a data.
    expect(foreign.statusCode).toBe(409);
    expect(foreign.body).toContain("SERVICE_NOT_CONNECTED");
    const noOrigin = await app.inject({
      method: "POST",
      url: "/api/v1/integrations/google-services/gmail/connect",
      headers: { authorization: `Bearer ${tokenA}` },
      payload: {}
    });
    expect(noOrigin.statusCode).toBe(403);
    expect(noOrigin.body).toContain("SERVICE_ORIGIN_DENIED");
  });

  it("runs the mail loop: prepare → send to the designated recipient → journal → revoke", async () => {
    await connect("gmail");
    const wrong = await inject("POST", "/api/v1/integrations/google-services/gmail/mail/prepare", {
      to: "someone-else@example.test",
      subject: "s",
      body: "b",
      client_request_id: "request-wrong-1"
    });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.body).toContain("SERVICE_RECIPIENT_NOT_ALLOWED");
    const prepared = await inject(
      "POST",
      "/api/v1/integrations/google-services/gmail/mail/prepare",
      {
        to: TEST_RECIPIENT,
        subject: "Смета",
        body: "Итог 19700",
        client_request_id: "request-send-001"
      }
    );
    expect(prepared.statusCode).toBe(201);
    const draft = prepared.json<{
      operation_id: string;
      draft_id: string;
      requires_confirmation: boolean;
    }>();
    expect(draft.requires_confirmation).toBe(true);
    expect(draft.draft_id).toBe("draft-1");
    const sent = await inject("POST", "/api/v1/integrations/google-services/gmail/mail/send", {
      operation_id: draft.operation_id
    });
    expect(sent.statusCode).toBe(200);
    const sentBody = sent.json<{
      state: string;
      message_id: string;
      event: { delivered: boolean; reason: string };
    }>();
    expect(sentBody.state).toBe("completed");
    expect(sentBody.message_id).toBe("msg-1");
    // Honest event delivery: no workflow bound → the receipt is not faked.
    expect(sentBody.event.delivered).toBe(false);
    expect(["WORKFLOW_NOT_BOUND", "AUTOMATION_UNAVAILABLE"]).toContain(sentBody.event.reason);
    const journal = await inject("GET", "/api/v1/integrations/google-services/gmail/operations");
    expect(journal.statusCode).toBe(200);
    expect(journal.body).toContain("completed");
    const revoked = await inject(
      "POST",
      "/api/v1/integrations/google-services/gmail/disconnect",
      {}
    );
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json<{ remote_revoked: boolean }>().remote_revoked).toBe(true);
    const view = await inject("GET", "/api/v1/integrations/google-services/gmail");
    expect(view.json<{ connected: boolean }>().connected).toBe(false);
  });

  it("runs the calendar loop: prepare → execute → readback correction", async () => {
    await connect("calendar");
    const prepared = await inject(
      "POST",
      "/api/v1/integrations/google-services/calendar/calendar/prepare",
      {
        calendar_id: "primary",
        summary: "Тестовое событие",
        start: "2026-11-30T10:00:00Z",
        end: "2026-11-30T11:00:00Z",
        description: "Приёмка",
        client_request_id: "calendar-req-1"
      }
    );
    expect(prepared.statusCode).toBe(201);
    const operationId = prepared.json<{ operation_id: string }>().operation_id;
    const created = await inject(
      "POST",
      "/api/v1/integrations/google-services/calendar/calendar/execute",
      {
        operation_id: operationId
      }
    );
    expect(created.statusCode).toBe(200);
    expect(created.json<{ state: string; event_id: string }>().event_id).toBe("event-1");
    const corrected = await inject(
      "POST",
      "/api/v1/integrations/google-services/calendar/calendar/correct",
      {
        event_id: "event-1",
        patch: { summary: "Обновлённая проверка" },
        client_request_id: "calendar-req-2"
      }
    );
    expect(corrected.statusCode).toBe(200);
    expect(corrected.json<{ verified: boolean }>().verified).toBe(true);
    const read = await inject(
      "GET",
      "/api/v1/integrations/google-services/calendar/calendar?time_min=2026-11-01T00:00:00Z&time_max=2026-12-01T00:00:00Z"
    );
    expect(read.statusCode).toBe(200);
  });
});
