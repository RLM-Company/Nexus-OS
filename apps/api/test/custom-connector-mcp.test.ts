import { randomUUID } from "node:crypto";
import { openDatabase, PolicyStore, ProjectStore, runMigrations } from "@cosmora/db";
import { expect, it, vi } from "vitest";
import { CustomConnectorStore } from "../src/integrations/custom-connector-store.js";
import { CustomCredentialCipher } from "../src/integrations/custom-connector-credentials.js";
import {
  CustomMcpStore,
  customMcpEndpoint
} from "../src/integrations/custom-connector-mcp-store.js";
import { CustomMcpExecution } from "../src/integrations/custom-connector-mcp-execution.js";
import { customConnectorGrantPrivacy } from "../src/integrations/custom-connector-grant-privacy.js";
import type { McpDiscovery } from "../src/mcp-discovery.js";
import { bindMcpToolList, boundMcpCatalogDigest } from "../src/mcp-bound-catalog.js";

it("rejects unsafe MCP endpoint syntax before persistence", () => {
  for (const endpoint of [
    "http://api.example.com/mcp",
    "https://127.0.0.1/mcp",
    "https://[::1]/mcp",
    "https://metadata.google.internal/mcp",
    "https://user:pass@api.example.com/mcp",
    "https://api.example.com/mcp?token=fixture",
    "https://api.example.com:8443/mcp",
    "https://api.example.com/a/../mcp"
  ])
    expect(() => customMcpEndpoint(endpoint)).toThrow("CUSTOM_MCP_ENDPOINT_INVALID");
  expect(customMcpEndpoint("https://api.example.com/mcp")).toBe("https://api.example.com/mcp");
});

it("owner creates a connection, confirms discovery, approves observed tools, confirms calls and revokes", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const project = new ProjectStore(db.sqlite).createEmptyProject(
      "fixture",
      "Fixture",
      "owner-a",
      "ACTIVE"
    );
    const scope = { ownerId: "owner-a", projectId: project.id };
    const drafts = new CustomConnectorStore(db.sqlite);
    const store = new CustomMcpStore(
      db.sqlite,
      drafts,
      new CustomCredentialCipher(Buffer.alloc(32, 1))
    );
    const settings = {
      endpoint: "https://api.example.com/mcp",
      bearer: "private-fixture-bearer",
      expected_generation: null,
      lifetime_seconds: 600,
      max_calls: 5
    };
    const connection = store.save(scope, "crm", settings);
    expect(connection.approved_tools).toEqual([]);
    expect(connection.catalog).toBeNull();
    expect(JSON.stringify(connection)).not.toContain("private-fixture-bearer");
    expect(
      JSON.stringify(db.sqlite.prepare("SELECT * FROM kosmora_custom_mcp_connections").all())
    ).not.toContain("private-fixture-bearer");
    expect(() => store.save(scope, "crm", settings)).toThrow("CUSTOM_MCP_CHANGED");
    expect(() => store.list({ ...scope, ownerId: "owner-b" })).toThrow("CUSTOM_PROJECT_NOT_FOUND");

    const policy = new PolicyStore(db.sqlite);
    const now = new Date().toISOString();
    const profile = policy.ensureProfile(project.id, now)!;
    policy.updateProfile({
      projectId: project.id,
      baseLevel: "A5",
      overrides: [],
      expectedVersion: profile.version,
      issuedAt: now
    });
    const catalog = ["contacts.list", "contacts.update"];
    let schemaType = "integer";
    const bound = () =>
      bindMcpToolList({
        tools: catalog.map((name) => ({
          name,
          inputSchema: { type: "object", properties: { limit: { type: schemaType } } }
        }))
      });
    const discover = vi.fn((guard?: () => void) => {
      guard?.();
      return Promise.resolve({ tools: catalog, hasMore: false });
    });
    const discoverBound = vi.fn((guard?: () => void) => {
      guard?.();
      return Promise.resolve(bound());
    });
    const callTool = vi.fn(
      (id: string, args: Record<string, unknown>, digest: string, guard?: () => void) => {
        guard?.();
        if (boundMcpCatalogDigest(bound()) !== digest)
          return Promise.reject(Error("CUSTOM_MCP_CATALOG_CHANGED"));
        expect(id).toBe("fixture-list");
        expect(args).toEqual({ limit: 2 });
        return Promise.resolve({ content: [{ type: "text", text: "private-fixture-result" }] });
      }
    );
    const factory = vi.fn((env: NodeJS.ProcessEnv): McpDiscovery => {
      expect(env.KOSMORA_MCP_BEARER).toBe("private-fixture-bearer");
      return {
        ownerId: scope.ownerId,
        projectId: scope.projectId,
        revision: "fixture",
        discover,
        discoverBound,
        callBoundTool: callTool,
        approvedTools: [{ id: "fixture-list", name: "contacts.list", kind: "write" }]
      };
    });
    const execution = new CustomMcpExecution(store, policy, () => false, factory);
    const approvePending = () => {
      const pending = policy.listConfirmations(project.id, "PENDING")[0]!;
      expect(
        policy.decideConfirmation({
          confirmationId: pending.confirmation_id,
          challengeNonce: pending.challenge_nonce,
          decision: "approve",
          decidedBy: scope.ownerId,
          approvalMethod: "session",
          decidedAt: new Date().toISOString()
        }).status
      ).toBe("APPROVED");
    };
    const plan = { generation: connection.generation, revision: 1, action: "discover" as const };
    const call = {
      ...plan,
      request_id: randomUUID(),
      reviewed_plan_sha256: execution.preview(scope, "crm", plan).reviewed_plan_sha256
    };
    expect((await execution.invoke(scope, "crm", call)).status).toBe("WAITING_CONFIRMATION");
    expect(factory).not.toHaveBeenCalled();
    approvePending();
    expect(await execution.invoke(scope, "crm", call)).toMatchObject({
      status: "EXECUTED",
      connection: { revision: 2 }
    });
    const observed = store.read(scope, "crm");
    expect(observed.catalog).toEqual(catalog);
    expect(observed.catalog_schema).toEqual(bound());
    expect(() =>
      store.approve(scope, "crm", observed, observed.catalog_sha256!, ["unknown"])
    ).toThrow("CUSTOM_MCP_CATALOG_CHANGED");
    const selected = store.approve(scope, "crm", observed, observed.catalog_sha256!, [
      "contacts.list"
    ]);
    expect(selected.revision).toBe(3);
    const action = {
      generation: selected.generation,
      revision: selected.revision,
      action: "call" as const,
      tool: "contacts.list",
      arguments: { limit: 2 }
    };
    expect(() => execution.preview(scope, "crm", { ...action, tool: "contacts.update" })).toThrow(
      "CUSTOM_MCP_TOOL_NOT_APPROVED"
    );
    const request = {
      ...action,
      request_id: randomUUID(),
      reviewed_plan_sha256: execution.preview(scope, "crm", action).reviewed_plan_sha256
    };
    expect((await execution.invoke(scope, "crm", request)).status).toBe("WAITING_CONFIRMATION");
    approvePending();
    await expect(
      execution.invoke(scope, "crm", request, () => {
        throw Error("CUSTOM_SESSION_CHANGED");
      })
    ).rejects.toThrow("CUSTOM_SESSION_CHANGED");
    expect(callTool).not.toHaveBeenCalled();
    expect(await execution.invoke(scope, "crm", request)).toMatchObject({
      status: "EXECUTED",
      response_available: true
    });
    expect(await execution.invoke(scope, "crm", request)).toMatchObject({
      status: "EXECUTED",
      replayed: true,
      response_available: false
    });
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(
      JSON.stringify(db.sqlite.prepare("SELECT * FROM policy_operations").all())
    ).not.toContain("private-fixture-result");

    const changed = { ...request, request_id: randomUUID() };
    expect((await execution.invoke(scope, "crm", changed)).status).toBe("WAITING_CONFIRMATION");
    approvePending();
    schemaType = "string";
    expect((await execution.invoke(scope, "crm", changed)).status).toBe("RECOVERY_REQUIRED");
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(store.read(scope, "crm").calls_admitted).toBe(3);
    const privacy = customConnectorGrantPrivacy(db.sqlite, undefined, execution);
    expect(JSON.stringify(await privacy.export("owner-a"))).not.toMatch(
      /bearer_ciphertext|private-fixture-bearer/
    );
    execution.revoke(scope, "crm", selected.generation);
    await expect(execution.invoke(scope, "crm", request)).rejects.toThrow("CUSTOM_MCP_NOT_FOUND");
    expect(store.list(scope)).toEqual([]);
  } finally {
    db.close();
  }
});
