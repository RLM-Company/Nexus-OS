import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import {
  openDatabase,
  runMigrations,
  ProjectStore,
  PolicyStore,
  EmergencyStopStore
} from "@cosmora/db";
import { configuredServiceConnections, SERVICE_CONNECTORS } from "../src/service-integrations.js";
import { buildApp } from "../src/app.js";

const token = "synthetic-delegated-credential";
const configured = (service: string, project = "project") => ({
  KOSMORA_SERVICE_TOKEN_FIXTURE: token,
  KOSMORA_SERVICE_CONNECTIONS_JSON: JSON.stringify([
    {
      service,
      project_id: project,
      owner_id: "local-owner",
      token_env: "KOSMORA_SERVICE_TOKEN_FIXTURE"
    }
  ])
});

it.each([
  [
    "gmail",
    "search",
    { query: "from:fixture@example.org" },
    "https://gmail.googleapis.com/gmail/v1/users/me/messages",
    "GET"
  ],
  [
    "gmail",
    "read",
    { id: "message_01" },
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/message_01",
    "GET"
  ],
  [
    "google-calendar",
    "list",
    { time_min: "2026-11-29T00:00:00Z" },
    "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    "GET"
  ],
  [
    "outlook-mail",
    "search",
    { query: "plan" },
    "https://graph.microsoft.com/v1.0/me/messages",
    "GET"
  ],
  [
    "outlook-mail",
    "read",
    { id: "AA_BB=" },
    "https://graph.microsoft.com/v1.0/me/messages/AA_BB%3D",
    "GET"
  ],
  ["outlook-calendar", "list", {}, "https://graph.microsoft.com/v1.0/me/calendar/events", "GET"],
  ["slack", "search", { query: "in:project plan" }, "https://slack.com/api/search.messages", "GET"],
  ["notion", "search", { query: "meeting" }, "https://api.notion.com/v1/search", "POST"]
] as const)(
  "uses a fixed provider endpoint for %s %s",
  async (service, operation, input, target, method) => {
    let calls = 0;
    const [connection] = configuredServiceConnections(configured(service), (request, init) => {
      calls++;
      expect(request instanceof URL).toBe(true);
      const url = request as URL;
      expect(url.origin + url.pathname).toBe(target);
      expect(init?.method).toBe(method);
      expect(init?.redirect).toBe("error");
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${token}`);
      if (service === "gmail" && operation === "search") {
        expect(url.searchParams.get("q")).toBe(input.query);
        expect(url.searchParams.get("maxResults")).toBe("20");
      }
      if (service === "notion") {
        expect(headers.get("notion-version")).toBe("2025-09-03");
        if (typeof init?.body !== "string") throw Error("Fixture body must be JSON text");
        expect(JSON.parse(init.body)).toMatchObject({ query: "meeting", page_size: 20 });
      }
      return Promise.resolve(
        Response.json(service === "slack" ? { ok: true, messages: { matches: [] } } : { items: [] })
      );
    });
    const result = await connection!.execute(operation, input);
    expect(result).toMatchObject({ service, operation });
    expect(JSON.stringify(result)).not.toContain(token);
    expect(calls).toBe(1);
    await expect(
      connection!.execute(operation, { url: "https://outside.example" })
    ).rejects.toThrow("SERVICE_INVALID_INPUT");
    expect(calls).toBe(1);
    await expect(connection!.execute("send", {})).rejects.toThrow("SERVICE_OPERATION_NOT_ALLOWED");
    expect(calls).toBe(1);
  }
);

it.each([
  "not-json",
  JSON.stringify([
    {
      service: "unknown",
      owner_id: "local-owner",
      project_id: "project",
      token_env: "KOSMORA_SERVICE_TOKEN_FIXTURE"
    }
  ]),
  JSON.stringify([
    { service: "gmail", owner_id: "local-owner", project_id: "project", token_env: "PATH" }
  ])
])("disables invalid service configuration", (raw) => {
  expect(
    configuredServiceConnections({ ...configured("gmail"), KOSMORA_SERVICE_CONNECTIONS_JSON: raw })
  ).toEqual([]);
});
it("rejects duplicate connections, absent credentials and secret-bearing responses", async () => {
  const env = configured("gmail"),
    entries = JSON.parse(env.KOSMORA_SERVICE_CONNECTIONS_JSON) as unknown[];
  expect(
    configuredServiceConnections({
      ...env,
      KOSMORA_SERVICE_CONNECTIONS_JSON: JSON.stringify([...entries, ...entries])
    })
  ).toEqual([]);
  expect(configuredServiceConnections({ ...env, KOSMORA_SERVICE_TOKEN_FIXTURE: "" })).toEqual([]);
  const [connection] = configuredServiceConnections(env, () =>
    Promise.resolve(Response.json({ echo: token }))
  );
  await expect(connection!.execute("search", { query: "plan" })).rejects.toThrow(
    "SERVICE_REMOTE_FAILED"
  );
});
it("bounds response bytes while streaming and never retries a remote error", async () => {
  let calls = 0;
  const [connection] = configuredServiceConnections(configured("gmail"), () => {
    calls++;
    return Promise.resolve(
      new Response('"' + "я".repeat(140_000) + '"', {
        headers: { "content-type": "application/json" }
      })
    );
  });
  await expect(connection!.execute("search", { query: "plan" })).rejects.toThrow(
    "SERVICE_RESPONSE_LIMIT"
  );
  expect(calls).toBe(1);
  const [slack] = configuredServiceConnections(configured("slack"), () =>
    Promise.resolve(Response.json({ ok: false, error: "invalid_auth" }))
  );
  await expect(slack!.execute("search", { query: "plan" })).rejects.toThrow(
    "SERVICE_RECONNECT_REQUIRED"
  );
});
it("isolates configured services by project, follows policy and journals replay/conflicts/stops", async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite),
    policy = new PolicyStore(db.sqlite),
    stop = new EmergencyStopStore(db.sqlite);
  const { project } = projects.createProject("Services", randomUUID()),
    { project: other } = projects.createProject("Other", randomUUID());
  const profile = policy.ensureProfile(project.id)!;
  let calls = 0;
  const connections = configuredServiceConnections(configured("gmail", project.id), () => {
    calls++;
    return Promise.resolve(Response.json({ messages: [] }));
  });
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: "https://kosmora.example" }),
    database: db,
    projectStore: projects,
    policyStore: policy,
    emergencyStopStore: stop,
    serviceConnections: connections
  });
  const root = `/api/v1/projects/${project.id}/integrations/services`,
    path = root + "/gmail/tools/search/call";
  const payload = { request_id: randomUUID(), arguments: { query: "plan" } };
  const post = (body = payload) =>
    app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example" },
      payload: body
    });
  try {
    expect(
      (await app.inject({ url: root })).json<{ services: { configured: boolean }[] }>().services
    ).toHaveLength(SERVICE_CONNECTORS.length);
    expect(
      (await app.inject({ url: root.replace(project.id, other.id) }))
        .json<{ services: { configured: boolean }[] }>()
        .services.every((item: { configured: boolean }) => !item.configured)
    ).toBe(true);
    expect(["WAITING_CONFIRMATION", "DENIED", "PAUSED"]).toContain(
      (await post()).json<{ status: string }>().status
    );
    expect(calls).toBe(0);
    policy.updateProfile({
      projectId: project.id,
      expectedVersion: profile.version,
      baseLevel: "A5",
      overrides: [],
      issuedAt: new Date().toISOString()
    });
    const request = { ...payload, request_id: randomUUID() };
    const last = async () =>
      (await app.inject({ url: root }))
        .json<{ services: { id: string; last_success_at: string | null }[] }>()
        .services.find((s) => s.id === "gmail")?.last_success_at;
    expect(await last()).toBeNull();
    expect((await post(request)).json()).toMatchObject({ status: "EXECUTED", replayed: false });
    const observed = await last();
    expect(observed).toMatch(/^\d{4}-/u);
    expect((await post(request)).json()).toMatchObject({ status: "EXECUTED", replayed: true });
    expect(await last()).toEqual(observed);
    expect(calls).toBe(1);
    expect(
      (await post({ ...request, arguments: { query: "changed" } })).json<{ status: string }>()
        .status
    ).toBe("PAUSED");
    expect(calls).toBe(1);
    expect(
      (
        await app.inject({
          method: "POST",
          url: path.replace(project.id, other.id),
          headers: { origin: "https://kosmora.example" },
          payload
        })
      ).statusCode
    ).toBe(503);
    expect(
      (
        await app.inject({
          method: "POST",
          url: path,
          headers: { origin: "https://outside.example" },
          payload
        })
      ).statusCode
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: path.replace("search/call", "send/call"),
          headers: { origin: "https://kosmora.example" },
          payload
        })
      ).statusCode
    ).toBe(404);
    stop.activateProject(project.id, "Fixture stop", "local-owner", "local-owner");
    expect((await post({ ...payload, request_id: randomUUID() })).statusCode).toBe(409);
    expect(calls).toBe(1);
  } finally {
    await app.close();
    db.close();
  }
});
