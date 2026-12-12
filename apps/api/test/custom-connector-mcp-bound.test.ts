import { expect, it, vi } from "vitest";
import { configuredMcpDiscovery } from "../src/mcp-discovery.js";
import { bindMcpToolList, boundMcpCatalogDigest } from "../src/mcp-bound-catalog.js";

const tool = (type = "integer") => ({
  name: "contacts.list",
  description: "Synthetic fixture",
  inputSchema: { type: "object", properties: { limit: { type } } }
});

it("fingerprints input and complete descriptor changes, not object key order", () => {
  const first = bindMcpToolList({ tools: [tool()] });
  const reordered = bindMcpToolList({
    tools: [
      {
        inputSchema: { properties: { limit: { type: "integer" } }, type: "object" },
        description: "Synthetic fixture",
        name: "contacts.list"
      }
    ]
  });
  expect(boundMcpCatalogDigest(first)).toBe(boundMcpCatalogDigest(reordered));
  expect(boundMcpCatalogDigest(first)).not.toBe(
    boundMcpCatalogDigest(bindMcpToolList({ tools: [tool("string")] }))
  );
  expect(boundMcpCatalogDigest(first)).not.toBe(
    boundMcpCatalogDigest(bindMcpToolList({ tools: [{ ...tool(), description: "Changed" }] }))
  );
  for (const raw of [
    { tools: [tool()], nextCursor: "more" },
    { tools: [tool(), tool()] },
    { tools: [{ name: "contacts.list" }] },
    { tools: [{ ...tool(), description: "private-fixture-bearer" }] }
  ])
    expect(() => bindMcpToolList(raw, "private-fixture-bearer")).toThrow(
      "CUSTOM_MCP_SCHEMA_INVALID"
    );
});

it("checks actual remote schemas in the same MCP session and refuses schema drift before tools/call", async () => {
  const methods: string[] = [];
  let schema = "integer";
  let sessions = 0;
  let listedSession = "";
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    await Promise.resolve();
    const headers = new Headers(init?.headers);
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (typeof init?.body !== "string") throw Error("Missing JSON request");
    const envelope = JSON.parse(init.body) as { method: string; id?: string };
    methods.push(envelope.method);
    const reply = (result: unknown, extra: Record<string, string> = {}) =>
      Response.json({ jsonrpc: "2.0", id: envelope.id, result }, { headers: extra });
    if (envelope.method === "initialize") {
      sessions++;
      return reply(
        { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
        { "mcp-session-id": "fixture-" + String(sessions) }
      );
    }
    if (envelope.method === "notifications/initialized") return new Response(null, { status: 202 });
    if (envelope.method === "tools/list") {
      listedSession = headers.get("mcp-session-id") ?? "";
      return reply({ tools: [tool(schema)] });
    }
    if (envelope.method === "tools/call") {
      expect(headers.get("mcp-session-id")).toBe(listedSession);
      expect(listedSession).toBe("fixture-" + String(sessions));
      return reply({ content: [{ type: "text", text: "fixture" }] });
    }
    throw Error("Unexpected request");
  });
  const pilot = configuredMcpDiscovery(
    {
      KOSMORA_MCP_URL: "https://api.example.com/mcp",
      KOSMORA_MCP_PROJECT: "project-a",
      KOSMORA_MCP_OWNER: "owner-a",
      KOSMORA_MCP_TOOLS_JSON: JSON.stringify([{ name: "contacts.list", kind: "write" }])
    },
    request
  )!;
  const catalog = await pilot.discoverBound!();
  const id = pilot.approvedTools![0]!.id;
  const digest = boundMcpCatalogDigest(catalog);
  expect(await pilot.callBoundTool!(id, { limit: 1 }, digest)).toEqual({
    content: [{ type: "text", text: "fixture" }]
  });
  expect(methods.filter((name) => name === "tools/call")).toHaveLength(1);
  schema = "string";
  await expect(pilot.callBoundTool!(id, { limit: 1 }, digest)).rejects.toThrow(
    "CUSTOM_MCP_CATALOG_CHANGED"
  );
  expect(methods.filter((name) => name === "tools/call")).toHaveLength(1);
  expect(sessions).toBe(3);
});
