import { randomUUID } from "node:crypto";
import { loadServerConfig } from "@cosmora/config";
import {
  openDatabase,
  runMigrations,
  ProjectStore,
  PolicyStore,
  EmergencyStopStore
} from "@cosmora/db";
import { buildApp } from "../src/app.js";
import { it, expect } from "vitest";
import {
  createServiceConnection,
  configuredServiceConnections,
  type ServiceId
} from "../src/service-integrations.js";
import { catalogReads, catalogResult } from "../src/integrations/catalog-reads.js";
import { serviceProvider, serviceWriteScope } from "../src/integrations/oauth-providers.js";
const bot = "12345678:" + "x".repeat(35);
const scope = (service: ServiceId) => ({
  service,
  projectId: "orders",
  ownerId: "local-owner",
  revision: "one"
});
const fixture = {
  id: "object-one",
  identifier: "T-1",
  title: "Task",
  url: "https://example.test/t",
  ignored: "omit-me"
};
const graph = { nodes: [fixture], pageInfo: { hasNextPage: true } };
const fixtures = {
  linear: { url: "https://api.linear.app/graphql", body: { data: { issues: graph } } },
  "github-projects": {
    url: "https://api.github.com/graphql",
    body: { data: { organization: { projectsV2: graph } } }
  },
  "google-tasks": {
    url: "https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=20",
    body: { kind: "tasks#taskLists", items: [fixture], nextPageToken: "omit-me" }
  },
  "microsoft-teams": {
    url: "https://graph.microsoft.com/v1.0/me/joinedTeams",
    body: { value: [{ ...fixture, displayName: "team" }] }
  },
  dropbox: {
    url: "https://api.dropboxapi.com/2/files/list_folder",
    body: {
      entries: [{ id: "id:one", ".tag": "folder", name: "docs" }],
      has_more: false,
      cursor: "omit-me"
    }
  },
  "telegram-bot": {
    url: "https://api.telegram.org/bot" + bot + "/getMe",
    body: {
      ok: true,
      result: { is_bot: true, id: 91234, username: "testbot", first_name: "Demo", extra: "omit-me" }
    }
  }
};
for (const {
  id,
  operations: [operation]
} of catalogReads) {
  const args = id === "github-projects" ? { organization: "sample-org" } : {};
  const token = id === "telegram-bot" ? bot : "delegated-fixture";
  it(id + " uses the fixed endpoint and refuses undeclared operations and arguments", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const [link] = configuredServiceConnections(
      {
        KOSMORA_SERVICE_CONNECTIONS_JSON: JSON.stringify([
          {
            service: id,
            project_id: "orders",
            owner_id: "local-owner",
            token_env: "KOSMORA_SERVICE_TOKEN_DEMO"
          }
        ]),
        KOSMORA_SERVICE_TOKEN_DEMO: token
      },
      (target, init) => {
        if (!(target instanceof URL)) throw Error("Expected planned URL");
        calls.push({ url: target.href, ...(init ? { init } : {}) });
        return Promise.resolve(Response.json(fixtures[id].body));
      }
    );
    const result = await link!.execute(operation, args);
    expect(result).toMatchObject({
      service: id,
      operation,
      data:
        id === "telegram-bot" ? { id: 91234, username: "testbot" } : { items: [expect.any(Object)] }
    });
    expect(JSON.stringify(result)).not.toContain("omit-me");
    expect(JSON.stringify(result)).not.toContain(token);
    const [call] = calls;
    expect(call?.url).toBe(fixtures[id].url);
    expect(call?.init?.redirect).toBe("error");
    expect(new Headers(call?.init?.headers).get("authorization")).toBe(
      id === "telegram-bot" ? null : "Bearer " + token
    );
    if (id === "github-projects" || id === "linear") {
      if (typeof call?.init?.body !== "string") throw Error("Expected GraphQL body");
      const payload = JSON.parse(call.init.body) as {
        query: string;
        variables?: unknown;
      };
      expect(payload.query).toMatch(/^query /u);
      expect(payload.query).not.toContain("sample-org");
      if (id === "github-projects") expect(payload.variables).toEqual({ login: "sample-org" });
    }
    if (id === "dropbox") {
      if (typeof call?.init?.body !== "string") throw Error("Expected Dropbox body");
      expect(JSON.parse(call.init.body)).toEqual({
        path: "",
        recursive: false,
        limit: 20
      });
    }
    expect(call?.init?.method).toEqual(
      ["linear", "github-projects", "dropbox"].includes(id) ? "POST" : "GET"
    );
    await expect(
      link!.execute(operation, { ...args, url: "https://example.test", query: "mutation" })
    ).rejects.toThrow("SERVICE_INVALID_INPUT");
    await expect(link!.execute("send", {})).rejects.toThrow("SERVICE_OPERATION_NOT_ALLOWED");
    if (id === "github-projects")
      await expect(link!.execute(operation, { organization: "org/name" })).rejects.toThrow(
        "SERVICE_INVALID_INPUT"
      );
    expect(calls).toHaveLength(1);
    expect(serviceWriteScope(id)).toBeUndefined();
    expect(serviceProvider(id)).toBe(
      id === "google-tasks" ? "google" : id === "microsoft-teams" ? "microsoft" : undefined
    );
  });
  it(id + " refuses malformed successes and does not retry", async () => {
    let count = 0;
    const link = createServiceConnection(
      scope(id),
      () => Promise.resolve(token),
      () => {
        count++;
        return Promise.resolve(
          Response.json({ error: "failure", errors: [{ message: "failed" }] })
        );
      }
    );
    await expect(link.execute(operation, args)).rejects.toThrow("SERVICE_REMOTE_FAILED");
    expect(count).toBe(1);
  });
}
it("keeps the bot token out of every reported error", async () => {
  for (const failing of [true, false]) {
    const link = createServiceConnection(
      scope("telegram-bot"),
      () => Promise.resolve(bot),
      (target) => {
        if (failing) throw Error(target instanceof URL ? target.href : "Unexpected target");
        return Promise.resolve(
          new Response(bot, { headers: { "content-type": "application/json" } })
        );
      }
    );
    await expect(link.execute("bot", {})).rejects.toEqual(Error("SERVICE_REMOTE_FAILED"));
  }
  const link = createServiceConnection(
    scope("telegram-bot"),
    () => Promise.resolve("bad/token"),
    () => {
      throw Error("unexpected request");
    }
  );
  await expect(link.execute("bot", {})).rejects.toThrow("SERVICE_CREDENTIAL_UNAVAILABLE");
});
it("refuses partial GraphQL responses and truncates provider pages without following links", () => {
  expect(() =>
    catalogResult("linear", { ...fixtures.linear.body, errors: [{ message: "partial" }] })
  ).toThrow("SERVICE_REMOTE_FAILED");
  expect(() => catalogResult("github-projects", { data: { organization: null } })).toThrow();
  const result = catalogResult("microsoft-teams", {
    value: Array.from({ length: 25 }, (_, i) => ({ id: String(i), displayName: "Example" }))
  });
  expect(result.items).toHaveLength(20);
  expect(result.has_more).toBe(true);
  expect(catalogResult("google-tasks", { kind: "tasks#taskLists" })).toEqual({
    items: [],
    has_more: false
  });
});
it("routes six project reads through policy, records only successful evidence and respects stop", async () => {
  const database = openDatabase(":memory:");
  await runMigrations(database);
  const projectStore = new ProjectStore(database.sqlite),
    policyStore = new PolicyStore(database.sqlite),
    emergencyStopStore = new EmergencyStopStore(database.sqlite);
  const { project } = projectStore.createProject("Catalog", randomUUID());
  const { project: other } = projectStore.createProject("Other", randomUUID());
  const profile = policyStore.ensureProfile(project.id)!;
  policyStore.updateProfile({
    projectId: project.id,
    expectedVersion: profile.version,
    baseLevel: "A5",
    overrides: [],
    issuedAt: new Date().toISOString()
  });
  const origin = "https://kosmora.example";
  let calls = 0,
    fail = true;
  const serviceConnections = catalogReads.map(({ id }) =>
    createServiceConnection(
      { ...scope(id), projectId: project.id },
      () => Promise.resolve(id === "telegram-bot" ? bot : "delegated-fixture"),
      () => {
        calls++;
        return Promise.resolve(
          fail ? Response.json({ error: "failed" }) : Response.json(fixtures[id].body)
        );
      }
    )
  );
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin }),
    database,
    projectStore,
    policyStore,
    emergencyStopStore,
    serviceConnections
  });
  const base = (id: string) => "/api/v1/projects/" + id + "/integrations/services";
  const status = async (id: string) =>
    (await app.inject({ url: base(id) }))
      .json<{ services: { id: string; configured: boolean; last_success_at: string | null }[] }>()
      .services.filter((service) => catalogReads.some((entry) => entry.id === service.id));
  const call = (id: string, op: string, request_id = randomUUID()) =>
    app.inject({
      method: "POST",
      url: base(project.id) + "/" + id + "/tools/" + op + "/call",
      headers: { origin },
      payload: {
        request_id,
        arguments: id === "github-projects" ? { organization: "sample-org" } : {}
      }
    });
  try {
    const before = await status(project.id);
    expect(before).toHaveLength(6);
    expect(before.every((item) => item.configured && item.last_success_at === null)).toBe(true);
    expect((await call("linear", "issues")).statusCode).not.toBe(200);
    expect((await status(project.id)).every((item) => item.last_success_at === null)).toBe(true);
    fail = false;
    for (const {
      id,
      operations: [op]
    } of catalogReads) {
      const key = randomUUID();
      const result = await call(id, op, key);
      expect(result.json(), id).toMatchObject({
        status: "EXECUTED",
        replayed: false,
        result: { service: id, operation: op }
      });
      expect(result.body).not.toContain(bot);
      expect((await call(id, op, key)).json()).toMatchObject({
        status: "EXECUTED",
        replayed: true
      });
    }
    expect((await status(project.id)).every((item) => item.last_success_at)).toBe(true);
    expect(
      (await status(other.id)).every((item) => !item.configured && item.last_success_at === null)
    ).toBe(true);
    emergencyStopStore.activateProject(project.id, "stop test", "local-owner", "local-owner");
    expect((await call("telegram-bot", "bot")).statusCode).toBe(409);
    expect(
      (await status(project.id)).every((item) => !item.configured && !item.last_success_at)
    ).toBe(true);
    expect(calls).toBe(7);
  } finally {
    await app.close();
    database.close();
  }
});
