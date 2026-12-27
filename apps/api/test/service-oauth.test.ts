import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import {
  openDatabase,
  runMigrations,
  ProjectStore,
  PolicyStore,
  EmergencyStopStore
} from "@cosmora/db";
import { loadServerConfig } from "@cosmora/config";
import { LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import { buildApp } from "../src/app.js";
import {
  ServiceGrantCipher,
  ServiceAccountStore,
  type OAuthGrant
} from "../src/integrations/oauth-store.js";
import { ServiceAccounts } from "../src/integrations/oauth-runtime.js";
import {
  configuredOAuthProviders,
  exchangeOAuth,
  type OAuthProvider
} from "../src/integrations/oauth-providers.js";
import { serviceAccountsPrivacy } from "../src/integrations/oauth-privacy.js";
import {
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  type ModelProviderAdapter
} from "@cosmora/model-gateway";
import { buildModelRuntime, loadModelRegistryDocument } from "../src/model-runtime.js";
import { GeneralChatRuntimeStore } from "../src/general-chat-runtime-store.js";
import { GeneralChatBackgroundRunCoordinator } from "../src/general-chat-background-run-coordinator.js";
import { ManagerBackgroundRunCoordinator } from "../src/manager-background-run-coordinator.js";
import { ManagerRuntimeProjectStore } from "../src/manager-runtime-project-store.js";
import { AccountStore } from "../src/account-settings/account-store.js";
import { RuntimeMetrics } from "../src/operations.js";
import type { ServiceToolAccess } from "../src/integrations/chat-tools.js";
const origin = "https://kosmora.example",
  owner = "local-owner",
  identity = LOCAL_DEVELOPMENT_IDENTITY;
const env = {
  KOSMORA_INTEGRATION_GOOGLE_CLIENT_ID: "fixture-google",
  KOSMORA_INTEGRATION_GOOGLE_CLIENT_SECRET: "fixture-google-secret",
  KOSMORA_INTEGRATION_MICROSOFT_CLIENT_ID: "fixture-ms",
  KOSMORA_INTEGRATION_MICROSOFT_CLIENT_SECRET: "fixture-ms-secret",
  KOSMORA_INTEGRATION_SLACK_CLIENT_ID: "fixture-slack",
  KOSMORA_INTEGRATION_SLACK_CLIENT_SECRET: "fixture-slack-secret",
  KOSMORA_INTEGRATION_SLACK_PKCE: "1",
  KOSMORA_INTEGRATION_NOTION_CLIENT_ID: "fixture-notion",
  KOSMORA_INTEGRATION_NOTION_CLIENT_SECRET: "fixture-notion-secret"
};
const providers = configuredOAuthProviders(origin, env);
const provider = (id: OAuthProvider["id"]) => providers.find((item) => item.id === id)!;
const grant: OAuthGrant = {
  accessToken: "synthetic-access",
  refreshToken: "synthetic-refresh",
  expiresAt: Date.now() + 3_600_000,
  scope: ["https://www.googleapis.com/auth/gmail.readonly"]
};
async function fixture() {
  const db = openDatabase(":memory:");
  await runMigrations(
    db,
    fileURLToPath(new URL("../../../packages/db/migrations", import.meta.url))
  );
  const projects = new ProjectStore(db.sqlite);
  const { project, run: seedRun } = projects.createProject("OAuth fixture", randomUUID());
  const store = new ServiceAccountStore(
    db.sqlite,
    new ServiceGrantCipher(new Uint8Array(32).fill(17))
  );
  return {
    db,
    projects,
    project,
    seedRun,
    store,
    scope: { ownerId: owner, projectId: project.id, service: "gmail" as const }
  };
}

it.each([
  ["gmail", "google", "https://www.googleapis.com/auth/gmail.readonly"],
  ["google-calendar", "google", "https://www.googleapis.com/auth/calendar.readonly"],
  ["google-tasks", "google", "https://www.googleapis.com/auth/tasks.readonly"],
  ["microsoft-teams", "microsoft", "Team.ReadBasic.All"],
  ["outlook-mail", "microsoft", "Mail.Read"],
  ["outlook-calendar", "microsoft", "Calendars.Read"],
  ["slack", "slack", "search:read"],
  ["notion", "notion", ""]
] as const)(
  "completes %s OAuth with the provider-specific token contract",
  async (service, id, scope) => {
    let calls = 0;
    const result = await exchangeOAuth(
      provider(id),
      service,
      { code: "fixture-code", verifier: "v".repeat(43) },
      (url, init) => {
        calls++;
        expect(url).toBe(provider(id).token);
        expect(init?.redirect).toBe("error");
        if (id === "notion") {
          expect(new Headers(init?.headers).get("authorization")).toMatch(/^Basic /u);
          expect(typeof init?.body).toBe("string");
          expect(JSON.parse(init?.body as string)).toMatchObject({
            grant_type: "authorization_code",
            code: "fixture-code"
          });
        } else {
          expect(init?.body).toBeInstanceOf(URLSearchParams);
          const body = init!.body as URLSearchParams;
          expect(body.get("code_verifier")).toBe("v".repeat(43));
          if (id === "slack") expect(body.has("client_secret")).toBe(false);
        }
        const token = {
          access_token: "synthetic-access",
          refresh_token: "synthetic-refresh",
          token_type: id === "slack" ? "user" : "Bearer",
          expires_in: 3600,
          scope
        };
        return Promise.resolve(
          Response.json(id === "slack" ? { ok: true, authed_user: token } : token)
        );
      }
    );
    expect(calls).toBe(1);
    expect(result.accessToken).toBe("synthetic-access");
    expect(result.scope).toEqual(scope ? [scope] : []);
  }
);
it("keeps unsupported OAuth config disabled and rejects widened grants", async () => {
  expect(configuredOAuthProviders("http://localhost", env)).toEqual([]);
  expect(
    configuredOAuthProviders(origin, { ...env, KOSMORA_INTEGRATION_SLACK_PKCE: "" }).some(
      (item) => item.id === "slack"
    )
  ).toBe(false);
  await expect(
    exchangeOAuth(provider("google"), "gmail", { code: "code", verifier: "v" }, () =>
      Promise.resolve(
        Response.json({
          access_token: "synthetic-access",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "https://mail.google.com/"
        })
      )
    )
  ).rejects.toThrow("SERVICE_SCOPE_MISMATCH");
});

it.each(["google", "microsoft", "slack", "notion"] as const)(
  "refreshes %s using its own protocol and preserves a missing refresh token",
  async (id) => {
    const service = id === "google" ? "gmail" : id === "microsoft" ? "outlook-mail" : id;
    const scope =
      id === "google"
        ? "https://www.googleapis.com/auth/gmail.readonly"
        : id === "microsoft"
          ? "Mail.Read"
          : id === "slack"
            ? "search:read"
            : "";
    const previous = { ...grant, scope: scope ? [scope] : [] };
    const refreshed = await exchangeOAuth(
      provider(id),
      service,
      { refreshToken: "synthetic-refresh" },
      (_url, init) => {
        const body =
          id === "notion"
            ? (JSON.parse(init!.body as string) as Record<string, string>)
            : Object.fromEntries(init!.body as URLSearchParams);
        expect(body.grant_type).toBe("refresh_token");
        expect(body.refresh_token).toBe("synthetic-refresh");
        expect(body.code).toBeUndefined();
        expect(body.code_verifier).toBeUndefined();
        if (id === "slack") expect(body.client_secret).toBe(provider("slack").clientSecret);
        return Promise.resolve(
          Response.json({
            ...(id === "slack" ? { ok: true } : {}),
            access_token: "synthetic-next",
            token_type: id === "slack" ? "user" : "Bearer",
            expires_in: 3600,
            scope
          })
        );
      },
      Date.now,
      previous
    );
    expect(refreshed.refreshToken).toBe("synthetic-refresh");
    expect(refreshed.accessToken).toBe("synthetic-next");
  }
);

it("clears revoked credentials and never retries a failed rotating refresh", async () => {
  const f = await fixture();
  let calls = 0;
  try {
    f.store.connect(f.store.begin(f.scope), grant);
    f.store.setChat(f.scope, true);
    const runtime = new ServiceAccounts(f.store, providers, origin, () => {
      calls++;
      return Promise.resolve(new Response(null, { status: 401 }));
    });
    await expect(runtime.connection(f.scope)!.execute("search", { query: "plan" })).rejects.toThrow(
      "SERVICE_RECONNECT_REQUIRED"
    );
    expect(f.store.row(f.scope)).toMatchObject({
      status: "reauth_required",
      grant_ciphertext: null,
      chat_enabled: 0
    });
    expect(runtime.connection(f.scope)).toBeUndefined();
    f.store.connect(f.store.begin(f.scope), { ...grant, expiresAt: Date.now() + 1000 });
    await expect(runtime.connection(f.scope)!.execute("search", { query: "plan" })).rejects.toThrow(
      "SERVICE_RECONNECT_REQUIRED"
    );
    expect(calls).toBe(2);
    expect(runtime.connection(f.scope)).toBeUndefined();
  } finally {
    f.db.close();
  }
});
it("encrypts grants for one owner/project/service, fences stale tickets and excludes credentials from export", async () => {
  const f = await fixture();
  try {
    const ticket = f.store.begin(f.scope),
      context = f.store.connect(ticket, grant),
      row = f.store.row(f.scope)!;
    expect(row.grant_ciphertext).not.toContain(grant.accessToken);
    expect(f.store.grant(context).grant).toEqual(grant);
    const cipher = new ServiceGrantCipher(new Uint8Array(32).fill(17));
    expect(() => cipher.open({ ...f.scope, service: "notion" }, row.grant_ciphertext!)).toThrow(
      "SERVICE_GRANT_UNREADABLE"
    );
    expect(() => f.store.begin({ ...f.scope, ownerId: "different-owner" })).toThrow(
      "PROJECT_NOT_FOUND"
    );
    const pending = f.store.begin(f.scope);
    f.store.disconnect(f.scope);
    expect(() => f.store.connect(pending, grant)).toThrow("SERVICE_CONNECTION_CHANGED");
    expect(() => f.store.grant(context)).toThrow("SERVICE_CONNECTION_CHANGED");
    const runtime = new ServiceAccounts(f.store, providers, origin);
    const exported = await serviceAccountsPrivacy(runtime).export(owner);
    expect(JSON.stringify(exported)).not.toContain("grant_ciphertext");
    expect(JSON.stringify(exported)).not.toContain(grant.refreshToken);
  } finally {
    f.db.close();
  }
});
it.each([
  ["google-tasks", "google", "https://www.googleapis.com/auth/tasks.readonly", "lists"],
  ["microsoft-teams", "microsoft", "Team.ReadBasic.All", "teams"]
] as const)(
  "connects %s with minimal consent and invalidates a captured reader on disconnect",
  async (service, id, permission, operation) => {
    const f = await fixture();
    const scope = { ...f.scope, service };
    let calls = 0;
    const runtime = new ServiceAccounts(f.store, providers, origin, (target) => {
      calls++;
      if (target === provider(id).token)
        return Promise.resolve(
          Response.json({
            access_token: grant.accessToken,
            refresh_token: grant.refreshToken,
            token_type: "Bearer",
            expires_in: 3600,
            scope: permission
          })
        );
      if (!(target instanceof URL)) throw Error("unexpected target");
      expect(target.hostname).toBe(
        id === "google" ? "tasks.googleapis.com" : "graph.microsoft.com"
      );
      return Promise.resolve(
        Response.json(id === "google" ? { kind: "tasks#taskLists", items: [] } : { value: [] })
      );
    });
    try {
      expect(() => runtime.begin(identity, f.project.id, service, true)).toThrow(
        "SERVICE_OAUTH_UNAVAILABLE"
      );
      const start = runtime.begin(identity, f.project.id, service);
      const url = new URL(start.authorization_url);
      expect(url.searchParams.get("scope")).toBe(
        permission + (id === "microsoft" ? " offline_access" : "")
      );
      expect(url.searchParams.get("code_challenge_method")).toBe("S256");
      expect(runtime.callback(identity, id, { state: start.state, code: "fixture" })).toContain(
        "integration_code=fixture"
      );
      await runtime.finish(identity, f.project.id, {
        state: start.state,
        proof: start.proof,
        code: "fixture"
      });
      expect(runtime.state(scope)).toMatchObject({
        state: "connected",
        chat_enabled: false,
        write_available: false
      });
      const captured = runtime.connection(scope)!;
      expect(await captured.execute(operation, {})).toMatchObject({
        service,
        operation,
        data: { items: [] }
      });
      f.store.setChat(scope, true);
      expect(runtime.state(scope).chat_enabled).toBe(true);
      runtime.disconnect(scope);
      expect(runtime.state(scope)).toMatchObject({ state: "disconnected", chat_enabled: false });
      await expect(captured.execute(operation, {})).rejects.toThrow();
      expect(calls).toBe(2);
    } finally {
      f.db.close();
    }
  }
);
it("binds consent to session/tab/project, consumes the code once and prevents a disconnected callback reviving access", async () => {
  const f = await fixture();
  let calls = 0;
  let release: ((value: Response) => void) | undefined;
  const runtime = new ServiceAccounts(f.store, providers, origin, () => {
    calls++;
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  try {
    const start = runtime.begin(identity, f.project.id, "gmail"),
      url = new URL(start.authorization_url);
    expect(url.searchParams.get("scope")).toBe(grant.scope[0]);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(
      runtime.callback({ ...identity, session_id: "other-session" }, "google", {
        state: start.state,
        code: "fixture-code"
      })
    ).toContain("integration_result=failed");
    await expect(
      runtime.finish(identity, f.project.id, {
        state: start.state,
        proof: "x".repeat(43),
        code: "fixture-code"
      })
    ).rejects.toThrow("SERVICE_OAUTH_FAILED");
    expect(calls).toBe(0);
    const target = new URL(
      runtime.callback(identity, "google", { state: start.state, code: "fixture-code" })
    );
    expect(target.search).not.toContain("fixture-code");
    expect(target.hash).toContain("fixture-code");
    expect(calls).toBe(0);
    const finishing = runtime.finish(identity, f.project.id, {
      state: start.state,
      proof: start.proof,
      code: "fixture-code"
    });
    expect(calls).toBe(1);
    const rejection = expect(finishing).rejects.toThrow("SERVICE_CONNECTION_CHANGED");
    runtime.disconnect(f.scope);
    release!(
      Response.json({
        access_token: grant.accessToken,
        refresh_token: grant.refreshToken,
        token_type: "Bearer",
        expires_in: 3600,
        scope: grant.scope.join(" ")
      })
    );
    await rejection;
    await expect(
      runtime.finish(identity, f.project.id, {
        state: start.state,
        proof: start.proof,
        code: "fixture-code"
      })
    ).rejects.toThrow("SERVICE_OAUTH_FAILED");
    expect(calls).toBe(1);
    expect(f.store.row(f.scope)?.status).toBe("disconnected");
  } finally {
    f.db.close();
  }
});
it("refreshes once for concurrent reads and rejects output after disconnect", async () => {
  const f = await fixture();
  let refreshes = 0,
    reads = 0;
  let release: ((response: Response) => void) | undefined;
  const runtime = new ServiceAccounts(f.store, providers, origin, (url) => {
    if (
      (typeof url === "string" ? url : url instanceof URL ? url.href : url.url) ===
      provider("google").token
    ) {
      refreshes++;
      return new Promise((resolve) => {
        release = resolve;
      });
    }
    reads++;
    return Promise.resolve(Response.json({ messages: [] }));
  });
  try {
    f.store.connect(f.store.begin(f.scope), { ...grant, expiresAt: Date.now() + 1000 });
    const connection = runtime.connection(f.scope)!;
    const first = connection.execute("search", { query: "plan" }),
      second = runtime.connection(f.scope)!.execute("search", { query: "notes" });
    expect(refreshes).toBe(1);
    release!(
      Response.json({
        access_token: "synthetic-next",
        refresh_token: "synthetic-refresh-next",
        token_type: "Bearer",
        expires_in: 3600,
        scope: grant.scope.join(" ")
      })
    );
    await Promise.all([first, second]);
    expect(refreshes).toBe(1);
    expect(reads).toBe(2);
    expect(f.store.grant(f.store.context(f.scope)).version).toBe(1);
    runtime.disconnect(f.scope);
    await expect(connection.execute("search", { query: "plan" })).rejects.toThrow(
      "SERVICE_CONNECTION_CHANGED"
    );
    expect(reads).toBe(2);
  } finally {
    f.db.close();
  }
});
it("connects through owner routes, uses the grant in the guarded API and clears it on disconnect", async () => {
  const f = await fixture(),
    policy = new PolicyStore(f.db.sqlite),
    stop = new EmergencyStopStore(f.db.sqlite);
  let remoteReads = 0;
  const accounts = new ServiceAccounts(f.store, providers, origin, (url) => {
    if (
      (typeof url === "string" ? url : url instanceof URL ? url.href : url.url) ===
      provider("google").token
    )
      return Promise.resolve(
        Response.json({
          access_token: grant.accessToken,
          refresh_token: grant.refreshToken,
          token_type: "Bearer",
          expires_in: 3600,
          scope: grant.scope.join(" ")
        })
      );
    remoteReads++;
    return Promise.resolve(Response.json({ messages: [] }));
  });
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin }),
    database: f.db,
    projectStore: f.projects,
    policyStore: policy,
    emergencyStopStore: stop,
    serviceAccounts: accounts
  });
  const root = `/api/v1/projects/${f.project.id}/integrations`,
    post = (path: string, payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: path, headers: { origin }, payload });
  try {
    const profile = policy.ensureProfile(f.project.id)!;
    policy.updateProfile({
      projectId: f.project.id,
      expectedVersion: profile.version,
      baseLevel: "A5",
      overrides: []
    });
    const start = (await post(root + "/accounts/gmail/connect", {})).json<{
      state: string;
      proof: string;
    }>();
    const finish = await post(root + "/accounts/finish", {
      state: start.state,
      proof: start.proof,
      code: "fixture-code"
    });
    expect(finish.statusCode).toBe(200);
    expect(finish.body).not.toContain(grant.accessToken);
    const status = (await app.inject({ url: root + "/services" })).json<{
      services: { id: string; configured: boolean }[];
    }>();
    expect(status.services.find((item) => item.id === "gmail")?.configured).toBe(true);
    expect(
      (
        await post(root + "/services/gmail/tools/search/call", {
          request_id: randomUUID(),
          arguments: { query: "plan" }
        })
      ).statusCode
    ).toBe(200);
    expect(remoteReads).toBe(1);
    expect((await post(root + "/accounts/gmail/disconnect", {})).statusCode).toBe(200);
    expect(
      (
        await post(root + "/services/gmail/tools/search/call", {
          request_id: randomUUID(),
          arguments: { query: "plan" }
        })
      ).statusCode
    ).toBe(503);
    expect(remoteReads).toBe(1);
  } finally {
    await app.close();
    f.db.close();
  }
});
it.each([
  [true, "A5", 1, 2],
  [true, "A0", 0, 2],
  [false, "A5", 0, 1]
] as const)(
  "executes project chat tools only after opt-in=%s at %s",
  async (chat, level, reads, turns) => {
    const f = await fixture(),
      policy = new PolicyStore(f.db.sqlite),
      stop = new EmergencyStopStore(f.db.sqlite);
    let remote = 0,
      rounds = 0;
    const accounts = new ServiceAccounts(f.store, providers, origin, () => {
      remote++;
      return Promise.resolve(Response.json({ messages: [{ id: "source-17" }] }));
    });
    f.store.connect(f.store.begin(f.scope), grant);
    f.store.setChat(f.scope, chat);
    const document = loadModelRegistryDocument("config/model-registry.v1.json");
    document.entries[0]!.capabilities.tool_calling = true;
    const adapter: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      async *stream(request) {
        await Promise.resolve();
        rounds++;
        if (rounds === 1 && chat) {
          expect(request.tools?.some((tool) => tool.function.name === "service_gmail_search")).toBe(
            true
          );
          yield {
            type: "tool.call",
            id: "fixture_call",
            name: "service_gmail_search",
            arguments: '{"query":"plan"}'
          };
          yield {
            type: "response.completed",
            provider: "mock",
            model: "manager-b0.1",
            finishReason: "tool_calls",
            usage: { inputTokens: 10, outputTokens: 5 }
          };
        } else {
          if (chat) {
            const result = JSON.parse(request.messages.at(-1)!.content) as { status: string };
            expect(result.status === "EXECUTED").toBe(level === "A5");
          } else expect(request.tools).toBeUndefined();
          yield { type: "text.delta", delta: remote ? "Found source-17" : "No source was read" };
          yield {
            type: "response.completed",
            provider: "mock",
            model: "manager-b0.1",
            finishReason: "stop",
            usage: { inputTokens: 20, outputTokens: 6 }
          };
        }
      }
    };
    const config = loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin });
    const runtime = await buildModelRuntime(config);
    const app = buildApp({
      config,
      database: f.db,
      projectStore: f.projects,
      policyStore: policy,
      emergencyStopStore: stop,
      serviceAccounts: accounts,
      manager: runtime.manager,
      modelGateway: new ModelGateway([adapter], new ModelRouter(new ModelRegistry(document)))
    });
    try {
      const profile = policy.ensureProfile(f.project.id)!;
      policy.updateProfile({
        projectId: f.project.id,
        expectedVersion: profile.version,
        baseLevel: level,
        overrides: []
      });
      const run = f.projects.createMessage(f.project.id, "Find my plan", randomUUID())!.run;
      const events = await app.inject({ url: `/api/v1/runs/${run.id}/events` });
      expect(events.body).toContain("event: run.completed");
      expect(remote).toBe(reads);
      expect(rounds).toBe(turns);
      expect(f.projects.getRun(run.id)).toMatchObject({
        status: "succeeded",
        input_tokens: chat ? 30 : 20,
        output_tokens: chat ? 11 : 6
      });
      expect(
        f.projects.getModelUsageForRun(run.id).map((row) => [row.attempt, row.status])
      ).toEqual(
        chat
          ? [
              [0, "committed"],
              [1, "committed"]
            ]
          : [[0, "committed"]]
      );
      expect(events.body).not.toContain(grant.accessToken);
    } finally {
      await app.close();
      f.db.close();
    }
  }
);

it.each([
  ["stream", false, "work"],
  ["background", false, "work"],
  ["background", true, "work"],
  ["stream", false, "kosmora"]
] as const)(
  "uses connected sources in %s %s %s chats with complete billing",
  async (execution, confidential, mode) => {
    const f = await fixture(),
      policy = new PolicyStore(f.db.sqlite),
      stop = new EmergencyStopStore(f.db.sqlite),
      chats = new GeneralChatRuntimeStore(f.db.sqlite),
      account = new AccountStore(f.db.sqlite),
      metrics = new RuntimeMetrics();
    account.migrate();
    let remote = 0,
      rounds = 0,
      access: ServiceToolAccess | undefined;
    const accounts = new ServiceAccounts(f.store, providers, origin, () => {
      remote++;
      return Promise.resolve(Response.json({ messages: [{ id: "source-17" }] }));
    });
    f.store.connect(f.store.begin(f.scope), grant);
    f.store.setChat(f.scope, true);
    const document = loadModelRegistryDocument("config/model-registry.v1.json");
    document.entries[0]!.capabilities.tool_calling = true;
    const adapter: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      async *stream(request) {
        await Promise.resolve();
        rounds++;
        if (rounds === 1 && !confidential) {
          expect(request.tools?.length).toBe(2);
          yield {
            type: "tool.call",
            id: "fixture_call",
            name: "service_gmail_search",
            arguments: '{"query":"plan"}'
          };
          yield {
            type: "response.completed",
            provider: "mock",
            model: "manager-b0.1",
            finishReason: "tool_calls",
            usage: { inputTokens: 10, outputTokens: 5 }
          };
        } else {
          if (confidential) expect(request.tools).toBeUndefined();
          else
            expect(JSON.parse(request.messages.at(-1)!.content)).toMatchObject({
              status: "EXECUTED"
            });
          yield {
            type: "text.delta",
            delta: remote ? "Found source-17" : "Private chat did not read project sources"
          };
          yield {
            type: "response.completed",
            provider: "mock",
            model: "manager-b0.1",
            finishReason: "stop",
            usage: { inputTokens: 20, outputTokens: 6 }
          };
        }
      }
    };
    const config = loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin }),
      runtime = await buildModelRuntime(config),
      gateway = new ModelGateway([adapter], new ModelRouter(new ModelRegistry(document)));
    const app = buildApp({
      config,
      database: f.db,
      projectStore: f.projects,
      policyStore: policy,
      emergencyStopStore: stop,
      serviceAccounts: accounts,
      manager: runtime.manager,
      modelGateway: gateway,
      chat: runtime.chat,
      generalChatStore: chats,
      accountStore: account,
      runtimeMetrics: metrics,
      generalChatRunExecutionMode: execution,
      serviceToolsCreated: (tools) => {
        access = tools;
      }
    });
    const coordinator = new GeneralChatBackgroundRunCoordinator({
      store: chats,
      modelGateway: gateway,
      chat: runtime.chat,
      runtimeMetrics: metrics,
      emergencyStopStore: stop,
      accountStore: account,
      ...(access ? { serviceTools: access } : {}),
      pollIntervalMs: 10
    });
    try {
      const profile = policy.ensureProfile(f.project.id)!;
      policy.updateProfile({
        projectId: f.project.id,
        expectedVersion: profile.version,
        baseLevel: "A5",
        overrides: []
      });
      const seed = chats.createChat("Setup", randomUUID(), owner, [], mode);
      chats.cancelRun(seed.run.id, owner);
      chats.updateChat(seed.chat.id, owner, { project_id: f.project.id, confidential });
      const run = chats.createMessage(seed.chat.id, "Find my plan", randomUUID(), owner)!.run;
      if (execution === "background") {
        coordinator.start();
        await vi.waitFor(() => expect(chats.getRun(run.id, owner)?.status).toBe("succeeded"), {
          timeout: 5000
        });
      } else {
        const events = await app.inject({ url: `/api/v1/chat-runs/${run.id}/events` });
        expect(events.body).toContain("event: run.completed");
      }
      expect(remote).toBe(confidential ? 0 : 1);
      expect(rounds).toBe(confidential ? 1 : 2);
      expect(chats.getRun(run.id, owner)).toMatchObject({
        status: "succeeded",
        input_tokens: confidential ? 20 : 30,
        output_tokens: confidential ? 6 : 11
      });
      expect(
        chats.getModelUsageForRun(run.id, owner).every((item) => item.status === "committed")
      ).toBe(true);
      expect(account.summary(owner).total_counted_tokens).toBe(confidential ? 26 : 41);
    } finally {
      await coordinator.stop();
      await app.close();
      f.db.close();
    }
  }
);

it("uses the same guarded project sources and commits every background Manager model turn", async () => {
  const f = await fixture();
  const projects = new ManagerRuntimeProjectStore(f.db.sqlite);
  const policy = new PolicyStore(f.db.sqlite);
  const stop = new EmergencyStopStore(f.db.sqlite);
  const account = new AccountStore(f.db.sqlite);
  const metrics = new RuntimeMetrics();
  account.migrate();
  let remote = 0;
  let rounds = 0;
  let access: ServiceToolAccess | undefined;
  const accounts = new ServiceAccounts(f.store, providers, origin, () => {
    remote++;
    return Promise.resolve(Response.json({ messages: [{ id: "manager-source" }] }));
  });
  f.store.connect(f.store.begin(f.scope), grant);
  f.store.setChat(f.scope, true);
  const document = loadModelRegistryDocument("config/model-registry.v1.json");
  document.entries[0]!.capabilities.tool_calling = true;
  const adapter: ModelProviderAdapter = {
    id: "mock",
    modelId: "manager-b0.1",
    async *stream(request) {
      await Promise.resolve();
      rounds++;
      if (rounds === 1) {
        expect(request.tools?.some((tool) => tool.function.name === "service_gmail_search")).toBe(
          true
        );
        yield {
          type: "tool.call",
          id: "manager_call",
          name: "service_gmail_search",
          arguments: '{"query":"plan"}'
        };
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "tool_calls",
          usage: { inputTokens: 10, outputTokens: 5 }
        };
      } else {
        expect(JSON.parse(request.messages.at(-1)!.content)).toMatchObject({ status: "EXECUTED" });
        yield { type: "text.delta", delta: "Found manager-source" };
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: 20, outputTokens: 6 }
        };
      }
    }
  };
  const config = loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: origin });
  const runtime = await buildModelRuntime(config);
  const gateway = new ModelGateway([adapter], new ModelRouter(new ModelRegistry(document)));
  const app = buildApp({
    config,
    database: f.db,
    projectStore: projects,
    policyStore: policy,
    emergencyStopStore: stop,
    serviceAccounts: accounts,
    manager: runtime.manager,
    modelGateway: gateway,
    accountStore: account,
    serviceToolsCreated: (tools) => {
      access = tools;
    }
  });
  const coordinator = new ManagerBackgroundRunCoordinator({
    store: projects,
    modelGateway: gateway,
    manager: runtime.manager,
    runtimeMetrics: metrics,
    emergencyStopStore: stop,
    accountStore: account,
    ...(access ? { serviceTools: access } : {}),
    pollIntervalMs: 10
  });
  try {
    const profile = policy.ensureProfile(f.project.id)!;
    policy.updateProfile({
      projectId: f.project.id,
      expectedVersion: profile.version,
      baseLevel: "A5",
      overrides: []
    });
    projects.cancelRun(f.seedRun.id, owner);
    const run = projects.createMessage(f.project.id, "Find my plan", randomUUID())!.run;
    coordinator.start();
    await vi.waitFor(() => expect(projects.getRun(run.id)?.status).toMatch(/succeeded|failed/), {
      timeout: 3000
    });
    expect(projects.getRun(run.id)?.status).toBe("succeeded");
    expect(remote).toBe(1);
    expect(rounds).toBe(2);
    expect(projects.getRun(run.id)).toMatchObject({ input_tokens: 30, output_tokens: 11 });
    expect(projects.getModelUsageForRun(run.id).map((row) => row.status)).toEqual([
      "committed",
      "committed"
    ]);
    expect(account.summary(owner).total_counted_tokens).toBe(41);
  } finally {
    await coordinator.stop();
    await app.close();
    f.db.close();
  }
});
