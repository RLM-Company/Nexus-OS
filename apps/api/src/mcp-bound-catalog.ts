import { createHash } from "node:crypto";
import { canonicalIntegrationArguments } from "./integration-request-key.js";

export type BoundMcpTool = {
  name: string;
  input_schema: Record<string, unknown>;
  descriptor_sha256: string;
};
export type BoundMcpCatalog = { version: 1; tools: BoundMcpTool[] };
const namePattern = /^[A-Za-z0-9_.-]{1,128}$/u;
const shaPattern = /^[a-f0-9]{64}$/u;
const record = (value: unknown) => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("CUSTOM_MCP_SCHEMA_INVALID");
  return value as Record<string, unknown>;
};

function boundedJson(value: unknown) {
  let count = 0;
  const visit = (item: unknown, depth: number) => {
    if (++count > 12000 || depth > 24) throw Error("CUSTOM_MCP_SCHEMA_INVALID");
    if (item === null || typeof item === "boolean" || typeof item === "string") return;
    if (typeof item === "number" && Number.isFinite(item)) return;
    if (Array.isArray(item)) {
      for (const child of item as unknown[]) visit(child, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(record(item))) {
      if (["__proto__", "constructor", "prototype"].includes(key))
        throw Error("CUSTOM_MCP_SCHEMA_INVALID");
      visit(child, depth + 1);
    }
  };
  visit(value, 0);
  const text = JSON.stringify(canonicalIntegrationArguments(value));
  if (typeof text !== "string" || Buffer.byteLength(text) > 64_000)
    throw Error("CUSTOM_MCP_SCHEMA_INVALID");
  return text;
}

export function boundMcpCatalogDigest(value: BoundMcpCatalog) {
  return createHash("sha256").update(boundedJson(value)).digest("hex");
}

export function validateBoundMcpCatalog(value: unknown): BoundMcpCatalog {
  const raw = record(value);
  if (
    raw.version !== 1 ||
    Object.keys(raw).length !== 2 ||
    !Array.isArray(raw.tools) ||
    raw.tools.length > 100
  )
    throw Error("CUSTOM_MCP_SCHEMA_INVALID");
  const tools = (raw.tools as unknown[])
    .map((entry) => {
      const item = record(entry);
      if (
        Object.keys(item).length !== 3 ||
        typeof item.name !== "string" ||
        !namePattern.test(item.name) ||
        typeof item.descriptor_sha256 !== "string" ||
        !shaPattern.test(item.descriptor_sha256)
      )
        throw Error("CUSTOM_MCP_SCHEMA_INVALID");
      const schema = record(item.input_schema);
      if (schema.type !== "object") throw Error("CUSTOM_MCP_SCHEMA_INVALID");
      return {
        name: item.name,
        input_schema: JSON.parse(boundedJson(schema)) as Record<string, unknown>,
        descriptor_sha256: item.descriptor_sha256
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (new Set(tools.map((tool) => tool.name)).size !== tools.length)
    throw Error("CUSTOM_MCP_SCHEMA_INVALID");
  const result = { version: 1 as const, tools };
  boundedJson(result);
  return result;
}

/** Never resolve remote JSON-schema references or execute schema annotations.
 * The complete descriptor is fingerprinted; only input schema is retained for
 * owner review. Hash equality detects observable changes, not remote behavior. */
export function bindMcpToolList(value: unknown, bearer?: string): BoundMcpCatalog {
  const raw = record(value);
  if (raw.nextCursor !== undefined || !Array.isArray(raw.tools) || raw.tools.length > 100)
    throw Error("CUSTOM_MCP_SCHEMA_INVALID");
  const text = boundedJson(raw);
  if (bearer && text.includes(bearer)) throw Error("CUSTOM_MCP_SCHEMA_INVALID");
  return validateBoundMcpCatalog({
    version: 1,
    tools: (raw.tools as unknown[]).map((entry) => {
      const tool = record(entry);
      return {
        name: tool.name,
        input_schema: tool.inputSchema,
        descriptor_sha256: createHash("sha256").update(boundedJson(tool)).digest("hex")
      };
    })
  });
}

/** Follow only opaque cursors returned by the current initialized session.
 * The existing catalogue limits are shared across pages. No partial result
 * can be used to approve or execute a tool. */
export async function collectBoundMcpCatalog(
  call: (method: string, params?: object) => Promise<Record<string, unknown>>,
  bearer?: string
): Promise<BoundMcpCatalog> {
  const cursors = new Set<string>();
  const names = new Set<string>();
  const tools: unknown[] = [];
  let bytes = 0;
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const raw = await call("tools/list", cursor === undefined ? undefined : { cursor });
    const encoded = boundedJson(raw);
    bytes += Buffer.byteLength(encoded);
    if (
      bytes > 64_000 ||
      (bearer && encoded.includes(bearer)) ||
      !Array.isArray(raw.tools) ||
      tools.length + raw.tools.length > 100
    )
      throw Error("CUSTOM_MCP_SCHEMA_INVALID");
    for (const entry of raw.tools as unknown[]) {
      const { name } = record(entry);
      if (typeof name !== "string" || !namePattern.test(name) || names.has(name))
        throw Error("CUSTOM_MCP_SCHEMA_INVALID");
      names.add(name);
      tools.push(entry);
    }
    if (!Object.hasOwn(raw, "nextCursor")) return bindMcpToolList({ tools }, bearer);
    const next = raw.nextCursor;
    if (
      typeof next !== "string" ||
      !next.trim() ||
      Buffer.byteLength(next) > 2048 ||
      /[\p{Cc}]/u.test(next) ||
      cursors.has(next)
    )
      throw Error("CUSTOM_MCP_SCHEMA_INVALID");
    cursors.add(next);
    cursor = next;
  }
  throw Error("CUSTOM_MCP_SCHEMA_INVALID");
}
