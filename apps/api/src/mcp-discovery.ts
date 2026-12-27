import { createHash, randomUUID } from "node:crypto";
import type { PolicyVerdict } from "@cosmora/contracts";
import { isIP } from "node:net";
import { requestPublicMcp } from "./mcp-transport.js";
import {
  collectBoundMcpCatalog,
  boundMcpCatalogDigest,
  type BoundMcpCatalog
} from "./mcp-bound-catalog.js";

const VERSION = "2025-11-25";
const SUPPORTED = new Set([VERSION, "2025-06-18"]);
const LIMIT = 64 * 1024;
const NAME = /^[A-Za-z0-9_.-]{1,128}$/u;

export type McpDocumentSource = { id: string; name: string; uri: string };
export type McpApprovedTool = { id: string; name: string; kind: "read" | "write" };

// Only a server-pinned anonymous outline may satisfy a bare integration scope.
// Resource-specific conditions, writes, custom servers and tool calls fail closed.
export function scopedOutlineAllowed(pilot: McpDiscovery, verdict: PolicyVerdict) {
  return (
    pilot.publicOutline === true &&
    !pilot.callTool &&
    pilot.documents?.length === 1 &&
    verdict.verdict === "ALLOW_WITH_LIMITS" &&
    verdict.evaluated_capabilities.some(
      (c) => c.capability_id === "integration.private.use" && c.mode === "SCOPED"
    ) &&
    verdict.evaluated_capabilities.every(
      (c) =>
        c.scope.length === 0 &&
        c.conditions.length === 0 &&
        (c.capability_id === "integration.private.use"
          ? c.mode === "SCOPED"
          : c.capability_id === "context.project.read" &&
            (c.mode === "AUTONOMOUS" || c.mode === "FULL"))
    )
  );
}

export interface McpDiscovery {
  publicOutline?: true;
  projectId: string;
  ownerId: string;
  revision: string;
  document?: { name: string; uri: string };
  documents?: readonly McpDocumentSource[];
  approvedTools?: readonly McpApprovedTool[];
  callTool?(
    this: void,
    id: string,
    args: Record<string, unknown>,
    assertActive?: () => void
  ): Promise<Record<string, unknown>>;
  readDocument?(this: void, documentId?: string, assertActive?: () => void): Promise<string>;
  discover(assertActive?: () => void): Promise<{ tools: string[]; hasMore: boolean }>;
  discoverBound?(assertActive?: () => void): Promise<BoundMcpCatalog>;
  callBoundTool?(
    id: string,
    args: Record<string, unknown>,
    catalogDigest: string,
    assertActive?: () => void
  ): Promise<Record<string, unknown>>;
}

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("MCP_INVALID_RESPONSE");
  return value as Record<string, unknown>;
};

async function responseObject(
  response: Response,
  id: string,
  listing: boolean
): Promise<Record<string, unknown>> {
  const mime = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!response.body || !["application/json", "text/event-stream"].includes(mime ?? "")) {
    await response.body?.cancel();
    throw new Error("MCP_INVALID_RESPONSE");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > LIMIT) throw new Error("MCP_RESPONSE_LIMIT");
      body += decoder.decode(chunk.value, { stream: true });
      if (mime !== "text/event-stream") continue;
      let boundary: RegExpExecArray | null;
      while ((boundary = /\r?\n\r?\n/u.exec(body))) {
        const event = body.slice(0, boundary.index);
        body = body.slice(boundary.index + boundary[0].length);
        const data = event
          .split(/\r?\n/u)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /u, ""))
          .join("\n");
        if (!data) continue;
        const message = record(JSON.parse(data));
        if (listing && message.method === "notifications/tools/list_changed")
          throw Error("CUSTOM_MCP_CATALOG_CHANGED");
        if (message.id === id) return message;
      }
    }
    if (mime === "application/json") return record(JSON.parse(body + decoder.decode()));
    throw new Error("MCP_INVALID_RESPONSE");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Configuration belongs to the deploy operator. No URL or credential comes from a request. */
export function configuredMcpDiscovery(
  env: NodeJS.ProcessEnv,
  request: typeof fetch = requestPublicMcp
): McpDiscovery | undefined {
  if (env.KOSMORA_MCP_SERVERS_JSON !== undefined) return configuredMcpPool(env, request);
  const { KOSMORA_MCP_URL, KOSMORA_MCP_PROJECT, KOSMORA_MCP_OWNER, KOSMORA_MCP_BEARER } = env;
  if (!KOSMORA_MCP_URL || !KOSMORA_MCP_PROJECT || !KOSMORA_MCP_OWNER) return;
  let endpoint: URL;
  try {
    endpoint = new URL(KOSMORA_MCP_URL);
  } catch {
    return;
  }
  const host = endpoint.hostname.replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    endpoint.search ||
    endpoint.port ||
    !host.includes(".") ||
    isIP(host) ||
    /(?:^|\.)(?:localhost|internal|local|test)$/u.test(host) ||
    (KOSMORA_MCP_BEARER && !/^[\x21-\x7e]{1,4096}$/u.test(KOSMORA_MCP_BEARER))
  )
    return;

  const uri = env.KOSMORA_MCP_DOCUMENT_URI;
  const approvedTools: McpApprovedTool[] = [];
  if (env.KOSMORA_MCP_TOOLS_JSON !== undefined) {
    try {
      const raw: unknown = JSON.parse(env.KOSMORA_MCP_TOOLS_JSON);
      if (!Array.isArray(raw) || raw.length > 32) return;
      const seen = new Set<string>();
      for (const item of raw) {
        const entry = record(item);
        if (
          Object.keys(entry).sort().join(",") !== "kind,name" ||
          typeof entry.name !== "string" ||
          !NAME.test(entry.name) ||
          !["read", "write"].includes(String(entry.kind)) ||
          seen.has(entry.name)
        )
          return;
        seen.add(entry.name);
        approvedTools.push({
          id: "tool_" + createHash("sha256").update(entry.name).digest("hex").slice(0, 24),
          name: entry.name,
          kind: entry.kind as "read" | "write"
        });
      }
    } catch {
      return;
    }
  }
  const name = env.KOSMORA_MCP_DOCUMENT_NAME;
  const repo = env.KOSMORA_MCP_DEEPWIKI_REPO;
  const deepWiki = endpoint.href === "https://mcp.deepwiki.com/mcp" && !KOSMORA_MCP_BEARER;
  const wikiList = env.KOSMORA_MCP_DEEPWIKI_DOCUMENTS_JSON;
  type ConfiguredDocument = McpDocumentSource & { wikiRepo?: string };
  const makeDocument = (uri: unknown, name: unknown): ConfiguredDocument | undefined => {
    if (
      typeof name !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,78}\.(txt|md)$/u.test(name) ||
      typeof uri !== "string" ||
      !/^[^\s\p{Cc}]{1,512}$/u.test(uri) ||
      !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(uri) ||
      /[?@#]/u.test(uri)
    )
      return;
    return { id: createHash("sha256").update(uri).digest("hex").slice(0, 32), uri, name };
  };
  const makeWikiDocument = (
    repository: unknown,
    filename: unknown
  ): ConfiguredDocument | undefined => {
    if (
      typeof repository !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u.test(repository)
    )
      return;
    const document = makeDocument("https://deepwiki.com/" + repository, filename);
    if (document) return { ...document, wikiRepo: repository };
  };
  function parseList(raw: string, wiki: boolean): ConfiguredDocument[] {
    if (raw.length > 8192) return [];
    try {
      const items: unknown = JSON.parse(raw);
      if (!Array.isArray(items) || items.length === 0 || items.length > 8) return [];
      const parsed = items.map((item: unknown) => {
        const entry = record(item);
        if (Object.keys(entry).length !== 2) return;
        return wiki
          ? makeWikiDocument(entry.repo, entry.name)
          : makeDocument(entry.uri, entry.name);
      });
      if (
        parsed.every((item) => item !== undefined) &&
        new Set(parsed.map((item) => item.wikiRepo?.toLowerCase() ?? item.id)).size ===
          parsed.length &&
        new Set(parsed.map((item) => item.name.toLowerCase())).size === parsed.length
      )
        return parsed;
    } catch {
      // An invalid allowlist disables document access.
    }
    return [];
  }

  const list = env.KOSMORA_MCP_DOCUMENTS_JSON;
  let documents: ConfiguredDocument[] = [];
  if (wikiList !== undefined) {
    if (deepWiki && list === undefined && !repo && !uri && !name)
      documents = parseList(wikiList, true);
  } else if (list !== undefined) {
    if (!repo && !uri && !name) documents = parseList(list, false);
  } else {
    const document = repo
      ? deepWiki && !uri && makeWikiDocument(repo, name)
      : makeDocument(uri, name);
    if (document) documents = [document];
  }

  const publicOutline =
    env.KOSMORA_MCP_PUBLIC_OUTLINE === "1" &&
    deepWiki &&
    !approvedTools.length &&
    !!repo &&
    documents.length === 1 &&
    documents[0]?.wikiRepo === repo;
  async function run<Output>(
    use: (
      capabilities: Record<string, unknown>,
      call: (method: string, params?: object) => Promise<Record<string, unknown>>
    ) => Promise<Output>,
    assertActive: () => void = () => {}
  ): Promise<Output> {
    const signal = AbortSignal.timeout(10_000);
    const headers = new Headers({
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(KOSMORA_MCP_BEARER ? { authorization: `Bearer ${KOSMORA_MCP_BEARER}` } : {})
    });
    const send = (method: string, params?: object, id?: string) => {
      assertActive();
      signal.throwIfAborted();
      const init: RequestInit = {
        method: "POST",
        redirect: "error",
        signal,
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          method,
          ...(id ? { id } : {}),
          ...(params ? { params } : {})
        })
      };
      return request === requestPublicMcp
        ? requestPublicMcp(endpoint, init, assertActive)
        : request(endpoint, init);
    };
    const checked = async (response: Response, id: string, listing = false) => {
      if (
        !response.ok ||
        response.redirected ||
        response.status === 206 ||
        response.headers.has("content-range")
      ) {
        await response.body?.cancel();
        throw new Error("MCP_REMOTE_FAILED");
      }
      const message = await responseObject(response, id, listing);
      assertActive();
      signal.throwIfAborted();
      if (message.jsonrpc !== "2.0" || message.id !== id || "error" in message)
        throw new Error("MCP_INVALID_RESPONSE");
      return record(message.result);
    };
    try {
      const id = randomUUID();
      const initial = await send(
        "initialize",
        {
          protocolVersion: VERSION,
          capabilities: {},
          clientInfo: { name: "Kosmora", version: "1" }
        },
        id
      );
      const handshake = await checked(initial, id);
      if (
        typeof handshake.protocolVersion !== "string" ||
        !SUPPORTED.has(handshake.protocolVersion)
      )
        throw new Error("MCP_UNSUPPORTED_VERSION");
      const capabilities = record(handshake.capabilities);
      headers.set("MCP-Protocol-Version", handshake.protocolVersion);
      const session = initial.headers.get("mcp-session-id");
      if (session !== null) {
        if (!/^[\x21-\x7e]{1,256}$/u.test(session)) throw new Error("MCP_INVALID_SESSION");
        headers.set("MCP-Session-Id", session);
      }
      const ready = await send("notifications/initialized");
      await ready.body?.cancel();
      if (ready.status !== 202 || ready.redirected) throw new Error("MCP_REMOTE_FAILED");
      return await use(capabilities, async (method, params) => {
        const callId = randomUUID();
        return checked(await send(method, params, callId), callId, method === "tools/list");
      });
    } finally {
      if (headers.has("MCP-Session-Id")) {
        try {
          const closing = await request(endpoint, {
            method: "DELETE",
            headers,
            signal,
            redirect: "error"
          });
          await closing.body?.cancel();
        } catch {
          // Servers may decline client-initiated session termination.
        }
      }
    }
  }

  return {
    ...(publicOutline ? { publicOutline: true as const } : {}),
    projectId: KOSMORA_MCP_PROJECT,
    ownerId: KOSMORA_MCP_OWNER,
    revision: createHash("sha256")
      .update(
        JSON.stringify([
          endpoint.href,
          KOSMORA_MCP_PROJECT,
          KOSMORA_MCP_OWNER,
          env.KOSMORA_MCP_REVISION ?? "1",
          approvedTools,
          documents,
          ...(publicOutline ? ["public-outline-v1"] : []),
          ...(KOSMORA_MCP_BEARER
            ? [createHash("sha256").update(KOSMORA_MCP_BEARER).digest("hex")]
            : [])
        ])
      )
      .digest("hex")
      .slice(0, 32),
    ...(approvedTools.length
      ? {
          approvedTools,
          callTool: (id: string, args: Record<string, unknown>, assertActive?: () => void) => {
            const tool = approvedTools.find((item) => item.id === id);
            if (!tool) return Promise.reject(new Error("MCP_TOOL_NOT_APPROVED"));
            const bytes = Buffer.byteLength(JSON.stringify(args), "utf8");
            if (bytes > 16_384) return Promise.reject(new Error("MCP_ARGUMENT_LIMIT"));
            return run(async (capabilities, call) => {
              record(capabilities.tools);
              const result = await call("tools/call", { name: tool.name, arguments: args });
              if (
                (result.isError !== undefined && result.isError !== false) ||
                !Array.isArray(result.content) ||
                (KOSMORA_MCP_BEARER && JSON.stringify(result).includes(KOSMORA_MCP_BEARER))
              )
                throw new Error("MCP_TOOL_FAILED");
              return result;
            }, assertActive);
          }
        }
      : {}),
    discoverBound: (assertActive) =>
      run(async (capabilities, call) => {
        if (!Object.hasOwn(capabilities, "tools")) return { version: 1 as const, tools: [] };
        record(capabilities.tools);
        return collectBoundMcpCatalog(call, KOSMORA_MCP_BEARER);
      }, assertActive),
    callBoundTool: (id, args, catalogDigest, assertActive) => {
      const tool = approvedTools.find((item) => item.id === id);
      if (!tool) return Promise.reject(Error("MCP_TOOL_NOT_APPROVED"));
      if (Buffer.byteLength(JSON.stringify(args)) > 16_384)
        return Promise.reject(Error("MCP_ARGUMENT_LIMIT"));
      return run(async (capabilities, call) => {
        record(capabilities.tools);
        // Verify the exact descriptor set in the SAME session as the call.
        const catalog = await collectBoundMcpCatalog(call, KOSMORA_MCP_BEARER);
        if (
          boundMcpCatalogDigest(catalog) !== catalogDigest ||
          !catalog.tools.some((item) => item.name === tool.name)
        )
          throw Error("CUSTOM_MCP_CATALOG_CHANGED");
        assertActive?.();
        const result = await call("tools/call", { name: tool.name, arguments: args });
        if (
          (result.isError !== undefined && result.isError !== false) ||
          !Array.isArray(result.content) ||
          (KOSMORA_MCP_BEARER && JSON.stringify(result).includes(KOSMORA_MCP_BEARER))
        )
          throw Error("MCP_TOOL_FAILED");
        return result;
      }, assertActive);
    },
    discover: (assertActive) =>
      run(async (capabilities, call) => {
        if (!Object.hasOwn(capabilities, "tools")) return { tools: [], hasMore: false };
        record(capabilities.tools);
        const result = await call("tools/list");
        if (!Array.isArray(result.tools) || result.tools.length > 100)
          throw new Error("MCP_INVALID_RESPONSE");
        const tools = result.tools.map((item: unknown) => {
          const name = record(item).name;
          if (typeof name !== "string" || !NAME.test(name)) throw new Error("MCP_INVALID_RESPONSE");
          return name;
        });
        if (new Set(tools).size !== tools.length) throw new Error("MCP_INVALID_RESPONSE");
        return {
          tools,
          hasMore: typeof result.nextCursor === "string" && result.nextCursor.length > 0
        };
      }, assertActive),
    ...(documents.length
      ? {
          ...(documents.length === 1
            ? { document: { uri: documents[0]!.uri, name: documents[0]!.name } }
            : {}),
          documents: documents.map(({ id, uri, name }) => ({ id, uri, name })),
          readDocument: (documentId, assertActive) => {
            const document = documentId
              ? documents.find(({ id }) => id === documentId)
              : documents.length === 1
                ? documents[0]
                : undefined;
            if (!document) return Promise.reject(new Error("MCP_DOCUMENT_UNAVAILABLE"));
            const wikiRepo = document.wikiRepo;
            return run(async (capabilities, call) => {
              if (wikiRepo) {
                record(capabilities.tools);
                const result = await call("tools/call", {
                  name: "read_wiki_structure",
                  arguments: { repoName: wikiRepo }
                });
                if (
                  (result.isError !== undefined && result.isError !== false) ||
                  !Array.isArray(result.content) ||
                  result.content.length !== 1
                )
                  throw new Error("MCP_INVALID_DOCUMENT");
                const item = record(result.content[0]);
                if (
                  item.type !== "text" ||
                  typeof item.text !== "string" ||
                  !item.text.startsWith("Available pages for " + wikiRepo + ":")
                )
                  throw new Error("MCP_INVALID_DOCUMENT");
                return item.text;
              }
              record(capabilities.resources);
              const result = await call("resources/read", { uri: document.uri });
              if (!Array.isArray(result.contents) || result.contents.length !== 1)
                throw new Error("MCP_INVALID_DOCUMENT");
              const item = record(result.contents[0]);
              if (
                item.uri !== document.uri ||
                "blob" in item ||
                typeof item.text !== "string" ||
                (item.mimeType !== undefined &&
                  item.mimeType !== "text/plain" &&
                  item.mimeType !== "text/markdown")
              )
                throw new Error("MCP_INVALID_DOCUMENT");
              return item.text;
            }, assertActive);
          }
        }
      : {})
  };
}

/** Multiple operator-approved servers, within the existing single project/owner
 * policy boundary. No endpoint, credentials or tool names come from a caller. */
function configuredMcpPool(
  env: NodeJS.ProcessEnv,
  request: typeof fetch
): McpDiscovery | undefined {
  const projectId = env.KOSMORA_MCP_PROJECT;
  const ownerId = env.KOSMORA_MCP_OWNER;
  if (!projectId || !ownerId || !env.KOSMORA_MCP_SERVERS_JSON) return;
  if (
    Object.keys(env).some(
      (key) =>
        key.startsWith("KOSMORA_MCP_") &&
        ![
          "KOSMORA_MCP_SERVERS_JSON",
          "KOSMORA_MCP_PROJECT",
          "KOSMORA_MCP_OWNER",
          "KOSMORA_MCP_REVISION"
        ].includes(key) &&
        !key.startsWith("KOSMORA_MCP_SERVER_KEY_") &&
        env[key]
    )
  )
    return;
  try {
    if (env.KOSMORA_MCP_SERVERS_JSON.length > 24000) return;
    const raw: unknown = JSON.parse(env.KOSMORA_MCP_SERVERS_JSON);
    if (!Array.isArray(raw) || !raw.length || raw.length > 4) return;
    const servers = new Map<string, McpDiscovery>();
    const endpoints = new Set<string>();
    const secrets = new Set<string>();
    const tools = new Map<
      string,
      { tool: McpApprovedTool; remote: string; server: McpDiscovery }
    >();
    for (const item of raw as unknown[]) {
      const value = record(item);
      const { id, url, bearer_env, tools: allowlist } = value;
      if (
        Object.keys(value).some((key) => !["id", "url", "bearer_env", "tools"].includes(key)) ||
        typeof id !== "string" ||
        !/^[a-z][a-z0-9_-]{0,15}$/u.test(id) ||
        servers.has(id) ||
        typeof url !== "string" ||
        !Array.isArray(allowlist)
      )
        return;
      const endpoint = new URL(url).href;
      if (endpoints.has(endpoint)) return;
      endpoints.add(endpoint);
      let bearer: string | undefined;
      if (bearer_env !== undefined) {
        if (
          typeof bearer_env !== "string" ||
          !/^KOSMORA_MCP_SERVER_KEY_[A-Z0-9_]{1,60}$/u.test(bearer_env) ||
          secrets.has(bearer_env) ||
          !env[bearer_env]
        )
          return;
        secrets.add(bearer_env);
        bearer = env[bearer_env];
      }
      const server = configuredMcpDiscovery(
        {
          KOSMORA_MCP_URL: endpoint,
          KOSMORA_MCP_PROJECT: projectId,
          KOSMORA_MCP_OWNER: ownerId,
          KOSMORA_MCP_BEARER: bearer,
          KOSMORA_MCP_TOOLS_JSON: JSON.stringify(allowlist),
          KOSMORA_MCP_REVISION: env.KOSMORA_MCP_REVISION
        },
        request
      );
      if (!server) return;
      servers.set(id, server);
      for (const remote of server.approvedTools ?? []) {
        const name = id + "." + remote.name;
        if (!NAME.test(name) || tools.size >= 32) return;
        const tool = {
          id: "tool_" + createHash("sha256").update(name).digest("hex").slice(0, 24),
          name,
          kind: remote.kind
        };
        if (tools.has(tool.id)) return;
        tools.set(tool.id, { tool, remote: remote.id, server });
      }
    }
    return {
      ownerId,
      projectId,
      revision: createHash("sha256")
        .update(JSON.stringify([...servers].map(([id, server]) => [id, server.revision])))
        .digest("hex")
        .slice(0, 32),
      approvedTools: [...tools.values()].map(({ tool }) => tool),
      async discover(assertActive = () => {}) {
        assertActive();
        const results = await Promise.all(
          [...servers].map(async ([id, server]) => ({
            id,
            result: await server.discover(assertActive)
          }))
        );
        assertActive();
        return {
          tools: results.flatMap(({ id, result }) => result.tools.map((name) => id + "." + name)),
          hasMore: results.some(({ result }) => result.hasMore)
        };
      },
      async callTool(id, args, assertActive = () => {}) {
        assertActive();
        const route = tools.get(id);
        if (!route?.server.callTool) throw Error("MCP_TOOL_NOT_APPROVED");
        const result = await route.server.callTool(route.remote, args, assertActive);
        assertActive();
        return result;
      }
    };
  } catch {
    return;
  }
}
