import { PolicyStore, ProjectStore, openDatabase, runMigrations } from "@cosmora/db";
import { describe, expect, it, vi } from "vitest";
import type { ConnectorDescriptor } from "@cosmora/contracts";
import {
  ConnectorRegistry,
  FIRST_SLICE_CONNECTORS,
  GuardedToolRuntime,
  createHttpConnectorTransport,
  mcpToolCall,
  connectorToolId,
  type HttpFetch
} from "../src/index.js";

const NOW = "2026-08-24T12:00:00.000Z";

/** Descriptor for a compatible HTTP/MCP-style connector. No credentials. */
const descriptor: ConnectorDescriptor = {
  id: "http-api",
  version: 1,
  app: "Compatible HTTP API",
  implementation: "packages/tool-runtime/src/http-connector.ts",
  auth_kind: "server.token",
  state: "not_connected",
  operations: [
    {
      id: "call",
      kind: "read",
      summary: "Call an allowlisted HTTP endpoint owned by the integration.",
      capability_ids: ["integration.private.use", "context.project.read"],
      result_checks: ["bytes.sha256"]
    }
  ]
};

const emptyFetch: HttpFetch = () =>
  Promise.resolve({ status: 200, text: () => Promise.resolve("") });

describe("HTTP/MCP-compatible connector transport", () => {
  it("validates base URL, path allowlist, method and strips credential headers", async () => {
    expect(() =>
      createHttpConnectorTransport({ baseUrl: "file:///etc", fetchImpl: emptyFetch })
    ).toThrow("INVALID_CONNECTOR_BASE_URL");
    const calls: Array<{ url: string; init: { method: string; headers: Record<string, string> } }> =
      [];
    const fetchImpl: HttpFetch = (url, init) => {
      calls.push({ url, init });
      return Promise.resolve({ status: 200, text: () => Promise.resolve("ok") });
    };
    const transport = createHttpConnectorTransport({
      baseUrl: "https://api.example.test/v1/",
      allowedMethods: ["GET", "POST"],
      fetchImpl
    });
    const context = {} as Parameters<typeof transport.execute>[1];
    const result = await transport.execute(
      {
        path: "/v1/tools/search/call",
        method: "POST",
        body: { q: "term" },
        headers: {
          Authorization: "fixture-credential",
          "X-Api-Key": "fixture",
          Cookie: "fixture",
          Host: "other.example",
          "Proxy-Authorization": "fixture",
          "X-HTTP-Method-Override": "DELETE",
          "x-ok": "1"
        }
      },
      context
    );
    expect(result).toEqual({ status: 200, ok: true, body: "ok" });
    expect(calls[0]!.init.headers.authorization).toBeUndefined();
    expect(calls[0]!.init.headers["x-api-key"]).toBeUndefined();
    expect(calls[0]!.init.headers["x-ok"]).toBe("1");
    expect(Object.keys(calls[0]!.init.headers).sort()).toEqual(["content-type", "x-ok"]);
    expect(calls[0]!.init.headers["content-type"]).toBe("application/json");
    await expect(transport.execute({ path: "https://evil.test/v1/x" }, context)).rejects.toThrow(
      "INVALID_CONNECTOR_PATH"
    );
    await expect(transport.execute({ path: "/other/x" }, context)).rejects.toThrow(
      "CONNECTOR_PATH_NOT_ALLOWED"
    );
    await expect(
      transport.execute({ path: "/v1/x", method: "PATCH" as "GET" }, context)
    ).rejects.toThrow("INVALID_CONNECTOR_METHOD");
  });

  it("requests confirmation for an HTTP write and replays its saved result", async () => {
    const db = openDatabase(":memory:");
    try {
      await runMigrations(db);
      const projectId = new ProjectStore(db.sqlite).createEmptyProject(
        "project",
        "HTTP fixture"
      ).id;
      const policy = new PolicyStore(db.sqlite);
      const profile = policy.ensureProfile(projectId, NOW);
      policy.updateProfile({
        projectId,
        baseLevel: "A2",
        overrides: [],
        expectedVersion: profile!.version,
        issuedAt: NOW
      });
      const runtime = new GuardedToolRuntime(policy, { now: () => NOW });
      const registry = new ConnectorRegistry(runtime);
      registry.register(FIRST_SLICE_CONNECTORS);
      const effect = vi.fn(emptyFetch);
      const toolId = connectorToolId("http-api", "write");
      registry.bindTransport(
        toolId,
        createHttpConnectorTransport({
          baseUrl: "https://api.example.test/v1/",
          allowedMethods: ["POST"],
          fetchImpl: effect
        })
      );
      registry.bindToRuntime();
      const request = {
        toolId,
        projectId,
        operationId: "http-operation",
        actorId: "manager",
        objectIds: [projectId],
        purpose: "Update synthetic item",
        idempotencyKey: "http-write",
        input: { method: "POST", path: "/v1/items", body: { id: 1 } }
      };
      const pending = await runtime.invoke(request);
      expect(pending.status).toBe("WAITING_CONFIRMATION");
      expect(effect).not.toHaveBeenCalled();
      if (pending.status !== "WAITING_CONFIRMATION") throw Error("Expected explicit approval");
      expect(
        policy.decideConfirmation({
          confirmationId: pending.confirmation.confirmation_id,
          challengeNonce: pending.confirmation.challenge_nonce,
          decision: "approve",
          decidedBy: "local-owner",
          approvalMethod: "session",
          decidedAt: NOW
        }).status
      ).toBe("APPROVED");
      expect(
        await runtime.invoke({
          ...request,
          input: { ...request.input, body: { id: 2 } }
        })
      ).toMatchObject({ status: "PAUSED" });
      expect(effect).not.toHaveBeenCalled();
      const executed = await runtime.invoke(request);
      expect(executed.status, JSON.stringify(executed.verdict)).toBe("EXECUTED");
      expect(await runtime.invoke(request)).toMatchObject({ status: "EXECUTED", replayed: true });
      expect(effect).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  it("advertises read by default and requires confirmation for an allowlisted write", async () => {
    const read = createHttpConnectorTransport({
      baseUrl: "https://api.example.test/v1",
      fetchImpl: emptyFetch
    });
    const write = createHttpConnectorTransport({
      baseUrl: "https://api.example.test/v1/",
      allowedMethods: ["POST"],
      fetchImpl: emptyFetch
    });
    const context = {} as Parameters<typeof read.execute>[1];
    await expect(read.execute({ path: "/v1/items", method: "POST" }, context)).rejects.toThrow(
      "INVALID_CONNECTOR_METHOD"
    );
    expect(read.requiresConfirmation).toBe(false);
    expect(write.requiresConfirmation).toBe(true);
    await expect(
      write.execute({ path: "/v1/%252foutside", method: "POST" }, context)
    ).rejects.toThrow("CONNECTOR_PATH_NOT_ALLOWED");
  });

  it("rejects credentials in URLs and counts UTF-8 bytes rather than characters", async () => {
    expect(() =>
      createHttpConnectorTransport({
        baseUrl: "https://user:pass@api.example.test",
        fetchImpl: emptyFetch
      })
    ).toThrow("INVALID_CONNECTOR_BASE_URL");
    const transport = createHttpConnectorTransport({
      baseUrl: "https://api.example.test",
      maxResponseBytes: 4,
      fetchImpl: () => Promise.resolve({ status: 200, text: () => Promise.resolve("яяя") })
    });
    const context = {} as Parameters<typeof transport.execute>[1];
    await expect(
      transport.execute({ path: "//user:pass@api.example.test/file" }, context)
    ).rejects.toThrow("CONNECTOR_PATH_NOT_ALLOWED");
    await expect(transport.execute({ path: "/file" }, context)).rejects.toThrow(
      "CONNECTOR_RESPONSE_TOO_LARGE"
    );
  });

  it("creates a namespaced MCP tool call and bounds oversized responses", async () => {
    expect(mcpToolCall("files.read", { path: "a.txt" })).toMatchObject({
      path: "/tools/files.read/call",
      method: "POST"
    });
    expect(() => mcpToolCall("bad name", {})).toThrow("INVALID_MCP_TOOL_NAME");
    const transport = createHttpConnectorTransport({
      baseUrl: "https://api.example.test",
      fetchImpl: () =>
        Promise.resolve({ status: 200, text: () => Promise.resolve("x".repeat(300)) }),
      maxResponseBytes: 100
    });
    const context = {} as Parameters<typeof transport.execute>[1];
    await expect(transport.execute({ path: "/anything" }, context)).rejects.toThrow(
      "CONNECTOR_RESPONSE_TOO_LARGE"
    );
  });

  it("denies redirects and cancels oversized streamed responses", async () => {
    const baseUrl = "https://api.example.test";
    const redirect = createHttpConnectorTransport({
      baseUrl,
      fetchImpl: (_url, init) => {
        expect(init.redirect).toBe("error");
        expect(init.signal).toBeInstanceOf(AbortSignal);
        return Promise.resolve(new Response(null, { status: 302 }));
      }
    });
    const context = {} as Parameters<typeof redirect.execute>[1];
    await expect(redirect.execute({ path: "/fixture" }, context)).rejects.toThrow(
      "CONNECTOR_REDIRECT_NOT_ALLOWED"
    );
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("яяя"));
      },
      cancel() {
        cancelled = true;
      }
    });
    const stream = createHttpConnectorTransport({
      baseUrl,
      maxResponseBytes: 4,
      fetchImpl: () => Promise.resolve(new Response(body))
    });
    await expect(stream.execute({ path: "/fixture" }, context)).rejects.toThrow(
      "CONNECTOR_RESPONSE_TOO_LARGE"
    );
    expect(cancelled).toBe(true);
  });

  it("stays fail-closed in the registry until a transport is explicitly bound", async () => {
    const database = openDatabase(":memory:");
    try {
      await runMigrations(database);
      const projectId = new ProjectStore(database.sqlite).createProject("HTTP connector", "http")
        .project.id;
      const policy = new PolicyStore(database.sqlite);
      policy.ensureProfile(projectId, NOW);
      const runtime = new GuardedToolRuntime(policy, { now: () => NOW });
      const registry = new ConnectorRegistry(runtime);
      registry.register([descriptor]);
      registry.bindToRuntime();
      const toolId = connectorToolId("http-api", "call");
      expect(registry.isWired(toolId)).toBe(false);
      expect(registry.status(projectId).connectors[0]).toMatchObject({
        id: "http-api",
        state: "not_connected",
        transport_wired: false
      });
      const paused = await registry.invoke({
        toolId,
        projectId,
        actorId: "manager",
        objectIds: [projectId],
        purpose: "unbound call",
        idempotencyKey: "k1",
        input: { path: "/v1/x" }
      });
      expect(paused.status).toBe("PAUSED");
    } finally {
      database.close();
    }
  });

  it("executes a bound descriptor through the policy-checked runtime once", async () => {
    const database = openDatabase(":memory:");
    try {
      await runMigrations(database);
      const projectId = new ProjectStore(database.sqlite).createProject("HTTP connector", "http2")
        .project.id;
      const policy = new PolicyStore(database.sqlite);
      policy.ensureProfile(projectId, NOW);
      const profile = policy.getProfile(projectId)!;
      policy.updateProfile({
        projectId,
        baseLevel: "A5",
        overrides: [],
        expectedVersion: profile.version,
        issuedAt: NOW
      });
      const runtime = new GuardedToolRuntime(policy, { now: () => NOW });
      const registry = new ConnectorRegistry(runtime);
      registry.register([descriptor]);
      let calls = 0;
      registry.bindTransport(
        connectorToolId("http-api", "call"),
        createHttpConnectorTransport({
          baseUrl: "https://api.example.test",
          fetchImpl: () => {
            calls++;
            return Promise.resolve({ status: 200, text: () => Promise.resolve('{"ok":true}') });
          }
        })
      );
      registry.bindToRuntime();
      expect(registry.isWired(connectorToolId("http-api", "call"))).toBe(true);
      const invocation = {
        toolId: connectorToolId("http-api", "call"),
        projectId,
        actorId: "manager",
        objectIds: [projectId],
        purpose: "bound call",
        idempotencyKey: "k2",
        input: { path: "/v1/files/a.txt" }
      };
      const first = await registry.invoke(invocation);
      const replay = await registry.invoke(invocation);
      expect(first.status).toBe("EXECUTED");
      expect(replay.status).toBe("EXECUTED");
      expect(calls).toBe(1); // idempotency replay, no second external call
    } finally {
      database.close();
    }
  });
});

it("rejects credential-bearing base queries and ambiguous path prefixes", () => {
  expect(() =>
    createHttpConnectorTransport({
      baseUrl: "https://api.example.test/v1/?secret=fixture",
      fetchImpl: emptyFetch
    })
  ).toThrow("INVALID_CONNECTOR_BASE_URL");
  expect(() =>
    createHttpConnectorTransport({
      baseUrl: "https://api.example.test/v1/",
      allowedPrefixes: ["/v1/../other"],
      fetchImpl: emptyFetch
    })
  ).toThrow("INVALID_CONNECTOR_PREFIX");
});

it("uses segment-boundary prefixes and denies unsafe forwarding and framing headers", async () => {
  const fetchImpl = vi.fn(emptyFetch);
  const transport = createHttpConnectorTransport({
    baseUrl: "https://api.example.test",
    allowedPrefixes: ["/v1"],
    fetchImpl
  });
  const context = {} as Parameters<typeof transport.execute>[1];
  await expect(transport.execute({ path: "/v10" }, context)).rejects.toThrow(
    "CONNECTOR_PATH_NOT_ALLOWED"
  );
  await expect(transport.execute({ path: "/v1/items?_METHOD=DELETE" }, context)).rejects.toThrow(
    "CONNECTOR_PATH_NOT_ALLOWED"
  );
  await expect(
    transport.execute({ path: "/v1", headers: { "x-test": "a\r\nb" } }, context)
  ).rejects.toThrow("INVALID_CONNECTOR_HEADER");
  expect(fetchImpl).not.toHaveBeenCalled();
  await transport.execute(
    {
      path: "/v1",
      headers: {
        "X-Forwarded-For": "fixture",
        "X-Kosmora-Authorization": "fixture",
        "Content-Length": "999",
        Connection: "upgrade",
        "X-Test": "ok"
      }
    },
    context
  );
  expect(fetchImpl.mock.calls[0]?.[1].headers).toEqual({ "x-test": "ok" });
});
