import { expect, it } from "vitest";
import { bindMcpToolList, boundMcpCatalogDigest } from "../src/mcp-bound-catalog.js";
import { configuredMcpDiscovery } from "../src/mcp-discovery.js";

const bearer = "private-pagination-fixture";
const tool = (name: string) => ({
  name,
  inputSchema: { type: "object", properties: { limit: { type: "integer" } } }
});
const approved = tool("contacts.list");
const other = tool("orders.list");
const args = { limit: 3 };
const digest = (tools: unknown[]) => boundMcpCatalogDigest(bindMcpToolList({ tools }));
type Page =
  | { tools: unknown[]; nextCursor?: unknown; _meta?: unknown }
  | "remote-error"
  | "partial"
  | "range"
  | "changed";

function fixture(pages: Page[], afterPage?: () => void) {
  const trace: { session: string | null; method: string; params: unknown }[] = [];
  const closed: (string | null)[] = [];
  let sessionNumber = 0;
  let index = 0;
  const request: typeof fetch = async (_url, init) => {
    await Promise.resolve();
    const session = new Headers(init?.headers).get("mcp-session-id");
    if (init?.method === "DELETE") {
      closed.push(session);
      return new Response(null, { status: 204 });
    }
    if (typeof init?.body !== "string") throw Error("Missing JSON request");
    const { id, method, params } = JSON.parse(init.body) as {
      id?: string;
      method: string;
      params?: unknown;
    };
    const reply = (result: unknown, headers: Record<string, string> = {}) =>
      Response.json({ jsonrpc: "2.0", id, result }, { headers });
    if (method === "initialize") {
      index = 0;
      sessionNumber++;
      return reply(
        { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
        { "mcp-session-id": "session-" + String(sessionNumber) }
      );
    }
    if (method === "notifications/initialized") return new Response(null, { status: 202 });
    trace.push({ session, method, params: params ?? {} });
    if (method === "tools/call") return reply({ content: [{ type: "text", text: "ok" }] });
    if (method !== "tools/list") throw Error("Unexpected request");
    const page = pages[index++];
    if (!page) throw Error("Unexpected extra page");
    afterPage?.();
    if (page === "remote-error")
      return Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "Failed" } });
    if (page === "range" || page === "partial")
      return Response.json(
        { jsonrpc: "2.0", id, result: { tools: [] } },
        page === "range" ? { headers: { "content-range": "bytes 0-19/42" } } : { status: 206 }
      );
    if (page === "changed")
      return new Response(
        'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n' +
          "data: " +
          JSON.stringify({ jsonrpc: "2.0", id, result: { tools: [] } }) +
          "\n\n",
        { headers: { "content-type": "text/event-stream" } }
      );
    return reply(page);
  };
  const pilot = configuredMcpDiscovery(
    {
      KOSMORA_MCP_URL: "https://api.example.com/mcp",
      KOSMORA_MCP_PROJECT: "project-a",
      KOSMORA_MCP_OWNER: "owner-a",
      KOSMORA_MCP_BEARER: bearer,
      KOSMORA_MCP_TOOLS_JSON: JSON.stringify([{ name: approved.name, kind: "write" }])
    },
    request
  )!;
  const invoke = (reviewed: string, guard?: () => void) =>
    pilot.callBoundTool!(pilot.approvedTools![0]!.id, args, reviewed, guard);
  return { discover: () => pilot.discoverBound!(), invoke, trace, closed };
}

it("rechecks every page in the call session even when the catalog is repaginated", async () => {
  const extra = tool("inventory.list");
  const pages = [{ tools: [other, extra], nextCursor: "p+2/a==" }, { tools: [approved] }];
  const { discover, invoke, trace, closed } = fixture(pages);
  const catalog = await discover();
  const reviewed = boundMcpCatalogDigest(catalog);
  expect(reviewed).toBe(digest([approved, other, extra]));
  pages.splice(0, 2, { tools: [extra], nextCursor: "p+2/b==" }, { tools: [approved, other] });
  expect(await invoke(reviewed)).toEqual({ content: [{ type: "text", text: "ok" }] });
  expect(trace).toEqual([
    { session: "session-1", method: "tools/list", params: {} },
    { session: "session-1", method: "tools/list", params: { cursor: "p+2/a==" } },
    { session: "session-2", method: "tools/list", params: {} },
    { session: "session-2", method: "tools/list", params: { cursor: "p+2/b==" } },
    { session: "session-2", method: "tools/call", params: { name: approved.name, arguments: args } }
  ]);
  expect(closed).toEqual(["session-1", "session-2"]);
});

const first = { tools: [approved], nextCursor: "a" };

it("rejects a later descriptor change even when the approved tool on page one is unchanged", async () => {
  const { invoke, trace } = fixture([first, { tools: [{ ...other, description: "changed" }] }]);
  await expect(invoke(digest([approved, other]))).rejects.toThrow();
  expect(trace.map((step) => step.method)).toEqual(["tools/list", "tools/list"]);
});

it("stops between pages when the grant is revoked", async () => {
  let active = true;
  const { invoke, trace, closed } = fixture([first, { tools: [other] }], () => {
    active = false;
  });
  await expect(
    invoke(digest([approved, other]), () => {
      if (!active) throw Error("Revoked");
    })
  ).rejects.toThrow();
  expect(trace.map((step) => step.method)).toEqual(["tools/list"]);
  expect(closed).toEqual(["session-1"]);
});

async function rejectPages(pages: Page[], reviewed = digest([approved])) {
  const { discover, invoke, trace, closed } = fixture(pages);
  await expect(discover()).rejects.toThrow();
  // Never trust a partial catalog, even when it matches the supplied approval.
  await expect(invoke(reviewed)).rejects.toThrow();
  expect(trace.map(({ session, method }) => [session, method])).toEqual(
    ["session-1", "session-2"].flatMap((session) => pages.map(() => [session, "tools/list"]))
  );
  expect(closed).toEqual(["session-1", "session-2"]);
}

it.each<[string, Page[]]>([
  ["remote error", [first, "remote-error"]],
  ["partial HTTP response", [first, "partial"]],
  ["range disguised as complete", [first, "range"]],
  ["catalog changed on stream", [first, "changed"]],
  ["duplicate name", [first, { tools: [approved] }]],
  ["non-string cursor", [{ ...first, nextCursor: 1 }]],
  ["null cursor", [{ ...first, nextCursor: null }]],
  ["empty cursor", [{ ...first, nextCursor: "" }]],
  ["control character", [{ ...first, nextCursor: "a\nb" }]],
  ["repeated cursor", [first, { tools: [other], nextCursor: "a" }]],
  [
    "cursor cycle",
    [first, { tools: [other], nextCursor: "b" }, { tools: [tool("last")], nextCursor: "a" }]
  ],
  ["secret in cursor", [{ ...first, nextCursor: "next-" + bearer }]],
  ["secret in metadata", [first, { tools: [other], _meta: { note: bearer } }]],
  ["secret in descriptor", [first, { tools: [{ ...other, description: bearer }] }]]
])("rejects an incomplete or invalid catalog (%s)", async (_reason, pages) => {
  await rejectPages(pages);
});

it("allows ten pages and 100 tools, but never requests an eleventh page or accepts tool 101", async () => {
  const tools = [approved, ...Array.from({ length: 99 }, (_, i) => tool("item_" + String(i)))];
  const pages = Array.from({ length: 10 }, (_, i) => ({
    tools: tools.slice(i * 10, i * 10 + 10),
    ...(i < 9 ? { nextCursor: "page-" + String(i + 2) } : {})
  }));
  const { discover, trace } = fixture(pages);
  expect(boundMcpCatalogDigest(await discover())).toBe(digest(tools));
  expect(trace).toHaveLength(10);
  await rejectPages(
    [...pages.slice(0, 9), { tools: tools.slice(90), nextCursor: "page-11" }],
    digest(tools)
  );
  await rejectPages([first, { tools: [...tools.slice(1), other] }], digest(tools));
});

it("limits combined raw descriptors to 64000 UTF-8 bytes before descriptions are discarded", async () => {
  const description = "я".repeat(16_000);
  const tools = [approved, other].map((item) => ({ ...item, description }));
  const bytes = Buffer.byteLength(JSON.stringify({ tools }));
  expect(bytes).toBeGreaterThan(64_000);
  expect(bytes).toBeLessThan(65_536);
  await rejectPages([{ tools: [tools[0]], nextCursor: "next" }, { tools: [tools[1]] }]);
});
