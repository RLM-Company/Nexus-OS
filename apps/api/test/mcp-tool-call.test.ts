import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { configuredMcpDiscovery } from "../src/mcp-discovery.js";
import { buildApp } from "../src/app.js";
import { loadServerConfig } from "@cosmora/config";
import {
  openDatabase,
  runMigrations,
  ProjectStore,
  PolicyStore,
  EmergencyStopStore
} from "@cosmora/db";

const env = {
  KOSMORA_MCP_URL: "https://mcp.example.org/mcp",
  KOSMORA_MCP_OWNER: "local-owner",
  KOSMORA_MCP_PROJECT: "project",
  KOSMORA_MCP_TOOLS_JSON: JSON.stringify([
    { name: "search", kind: "read" },
    { name: "create_task", kind: "write" }
  ])
};
function approveCall(policy: PolicyStore, project: string, tool: string, request: string) {
  const operation = policy.getOperation(project, `mcp-call:${tool}:${request}`)!;
  const confirmation = policy.getConfirmation(operation.confirmation_id!)!;
  expect(
    policy.decideConfirmation({
      confirmationId: confirmation.confirmation_id,
      challengeNonce: confirmation.challenge_nonce,
      decision: "approve",
      decidedBy: "local-owner",
      approvalMethod: "step_up"
    }).status
  ).toBe("APPROVED");
}
it("does not call a write tool before policy approval or blindly retry an uncertain write", async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite),
    policy = new PolicyStore(db.sqlite),
    stop = new EmergencyStopStore(db.sqlite);
  const { project } = projects.createProject("MCP policy fixture", randomUUID());
  const profile = policy.ensureProfile(project.id)!;
  let calls = 0;
  const tool = { id: "tool_" + "b".repeat(24), name: "create_task", kind: "write" as const };
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: "https://kosmora.example" }),
    database: db,
    projectStore: projects,
    policyStore: policy,
    emergencyStopStore: stop,
    mcpDiscovery: {
      projectId: project.id,
      ownerId: "local-owner",
      revision: "fixture",
      approvedTools: [tool],
      discover: () => Promise.resolve({ tools: [tool.name], hasMore: false }),
      callTool: () => {
        calls++;
        return Promise.reject(Error("Fixture lost response after possible effect"));
      }
    }
  });
  const path = `/api/v1/projects/${project.id}/integrations/mcp/tools/${tool.id}/call`;
  const post = (request_id: string) =>
    app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example" },
      payload: { request_id, arguments: {} }
    });
  try {
    expect(["WAITING_CONFIRMATION", "DENIED", "PAUSED"]).toContain(
      (await post(randomUUID())).json<{ status: string }>().status
    );
    expect(calls).toBe(0);
    policy.updateProfile({
      projectId: project.id,
      expectedVersion: profile.version,
      baseLevel: "A5",
      overrides: [],
      issuedAt: new Date().toISOString()
    });
    const id = randomUUID();
    expect((await post(id)).json<{ status: string }>().status).toBe("WAITING_CONFIRMATION");
    expect(calls).toBe(0);
    approveCall(policy, project.id, tool.id, id);
    expect((await post(id)).json<{ status: string }>().status).toBe("RECOVERY_REQUIRED");
    expect(calls).toBe(1);
    expect((await post(id)).json<{ status: string }>().status).toBe("RECOVERY_REQUIRED");
    expect(calls).toBe(1);
  } finally {
    await app.close();
    db.close();
  }
});
it("calls only approved tools using MCP JSON-RPC, rejects remote failure and bounds UTF-8 input", async () => {
  let result: unknown = { content: [{ type: "text", text: "Found document" }] };
  const calls: unknown[] = [];
  const pilot = configuredMcpDiscovery(env, (_url, init) => {
    if (typeof init?.body !== "string") throw Error("Fixture body must be JSON text");
    const rpc = JSON.parse(init.body) as { id?: string; method: string; params?: unknown };
    if (rpc.method === "notifications/initialized")
      return Promise.resolve(new Response(null, { status: 202 }));
    if (rpc.method === "tools/call") calls.push(rpc.params);
    return Promise.resolve(
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result:
          rpc.method === "initialize"
            ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
            : result
      })
    );
  })!;
  await expect(pilot.callTool!(pilot.approvedTools![0]!.id, { query: "plan" })).resolves.toEqual(
    result
  );
  expect(calls).toEqual([{ name: "search", arguments: { query: "plan" } }]);
  await expect(pilot.callTool!("unknown", {})).rejects.toThrow("MCP_TOOL_NOT_APPROVED");
  await expect(
    pilot.callTool!(pilot.approvedTools![0]!.id, { query: "я".repeat(9000) })
  ).rejects.toThrow("MCP_ARGUMENT_LIMIT");
  result = { isError: true, content: [] };
  await expect(pilot.callTool!(pilot.approvedTools![0]!.id, {})).rejects.toThrow("MCP_TOOL_FAILED");
});
it("rejects an MCP response echoing the configured credential", async () => {
  const credential = "synthetic-mcp-credential";
  const pilot = configuredMcpDiscovery({ ...env, KOSMORA_MCP_BEARER: credential }, (_url, init) => {
    if (typeof init?.body !== "string") throw Error("Fixture body must be JSON text");
    const rpc = JSON.parse(init.body) as { id?: string; method: string };
    if (rpc.method === "notifications/initialized")
      return Promise.resolve(new Response(null, { status: 202 }));
    return Promise.resolve(
      Response.json({
        jsonrpc: "2.0",
        id: rpc.id,
        result:
          rpc.method === "initialize"
            ? { protocolVersion: "2025-11-25", capabilities: { tools: {} } }
            : { content: [{ type: "text", text: credential }] }
      })
    );
  })!;
  await expect(pilot.callTool!(pilot.approvedTools![0]!.id, {})).rejects.toThrow("MCP_TOOL_FAILED");
});
it.each([
  "not JSON",
  '[{"name":"search","kind":"read"},{"name":"search","kind":"write"}]',
  '[{"name":"search","kind":"trusted"}]'
])("rejects ambiguous tool configuration %s", (raw) => {
  expect(configuredMcpDiscovery({ ...env, KOSMORA_MCP_TOOLS_JSON: raw })).toBeUndefined();
});
it("routes approved calls through owner/project policy and replays without a second effect", async () => {
  const db = openDatabase(":memory:");
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite),
    policy = new PolicyStore(db.sqlite),
    stop = new EmergencyStopStore(db.sqlite);
  const { project } = projects.createProject("Integration fixture", randomUUID());
  const { project: other } = projects.createProject("Other", randomUUID());
  const profile = policy.ensureProfile(project.id)!;
  policy.updateProfile({
    projectId: project.id,
    expectedVersion: profile.version,
    baseLevel: "A5",
    overrides: [],
    issuedAt: new Date().toISOString()
  });
  let calls = 0;
  const tool = { id: "tool_" + "a".repeat(24), name: "create_task", kind: "write" as const };
  const app = buildApp({
    config: loadServerConfig({ NODE_ENV: "test", WEB_ORIGIN: "https://kosmora.example" }),
    database: db,
    projectStore: projects,
    policyStore: policy,
    emergencyStopStore: stop,
    mcpDiscovery: {
      projectId: project.id,
      ownerId: "local-owner",
      revision: "fixture",
      approvedTools: [tool],
      discover: () => Promise.resolve({ tools: [tool.name], hasMore: false }),
      callTool: () => {
        calls++;
        return Promise.resolve({ content: [{ type: "text", text: "Created task 1" }] });
      }
    }
  });
  const path = `/api/v1/projects/${project.id}/integrations/mcp/tools/${tool.id}/call`;
  const payload = {
    request_id: randomUUID(),
    arguments: { title: "Synthetic task", nested: { a: 1, b: 2 } }
  };
  try {
    const first = await app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example" },
      payload
    });
    expect(first.statusCode).toBe(200);
    expect(first.json<{ status: string }>().status).toBe("WAITING_CONFIRMATION");
    expect(calls).toBe(0);
    approveCall(policy, project.id, tool.id, payload.request_id);
    const executed = await app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example" },
      payload
    });
    expect(executed.json<{ status: string }>().status).toBe("EXECUTED");
    const replay = await app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example" },
      payload
    });
    expect(replay.json<{ replayed: boolean }>().replayed).toBe(true);
    expect(calls).toBe(1);
    const reordered = await app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example" },
      payload: { ...payload, arguments: { nested: { b: 2, a: 1 }, title: "Synthetic task" } }
    });
    expect(reordered.json<{ replayed: boolean }>().replayed).toBe(true);
    expect(calls).toBe(1);
    const conflict = await app.inject({
      method: "POST",
      url: path,
      headers: { origin: "https://kosmora.example" },
      payload: { ...payload, arguments: { title: "Changed task" } }
    });
    expect(conflict.json<{ status: string }>().status).toBe("PAUSED");
    expect(calls).toBe(1);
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
          url: path.replace(project.id, other.id),
          headers: { origin: "https://kosmora.example" },
          payload
        })
      ).statusCode
    ).toBe(503);
    expect(calls).toBe(1);
    stop.activateProject(project.id, "Fixture stop", "local-owner", "local-owner");
    expect(
      (
        await app.inject({
          method: "POST",
          url: path,
          headers: { origin: "https://kosmora.example" },
          payload
        })
      ).statusCode
    ).toBe(409);
    expect(calls).toBe(1);
  } finally {
    await app.close();
    db.close();
  }
});
