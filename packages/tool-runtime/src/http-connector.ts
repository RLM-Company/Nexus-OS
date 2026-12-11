import type { ConnectorTransport } from "./connector-registry.js";

/**
 * Stage-three item 4: a compatible HTTP API / MCP connector adapter.
 *
 * This is deliberately NOT a new network client with its own permissions:
 * it is a ConnectorTransport that can be bound to ConnectorRegistry, so every
 * invocation still goes through GuardedToolRuntime (policy verdict,
 * confirmation, idempotency, owner/project scope, replay, RECOVERY_REQUIRED).
 *
 * The fetch implementation is injectable. Tests and local acceptance use a
 * fixture; a real deployment must inject a vetted, owner-approved transport.
 * No credentials, tokens or endpoints live in descriptors or in this module.
 */
type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

export type HttpConnectorInput = {
  path: string;
  method?: HttpMethod;
  body?: unknown;
  headers?: Record<string, string>;
};

export type HttpConnectorResult = {
  status: number;
  ok: boolean;
  body: string;
};

export type HttpFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    redirect: "error";
    signal: AbortSignal;
  }
) => Promise<{ status: number; body?: ReadableStream<Uint8Array> | null; text(): Promise<string> }>;

/** Allowlist of URL prefixes. A connector can never call an arbitrary host. */
export type HttpConnectorOptions = {
  baseUrl: string;
  allowedPrefixes?: readonly string[];
  allowedMethods?: readonly HttpMethod[];
  fetchImpl: HttpFetch;
  maxResponseBytes?: number;
  timeoutMs?: number;
};

const DEFAULT_MAX_BYTES = 256_000;
const SAFE_METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);

export function createHttpConnectorTransport(options: HttpConnectorOptions): ConnectorTransport {
  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch {
    throw new Error("INVALID_CONNECTOR_BASE_URL");
  }
  if (
    (base.protocol !== "https:" && base.protocol !== "http:") ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    throw new Error("INVALID_CONNECTOR_BASE_URL");
  const prefixes = options.allowedPrefixes ?? [base.pathname.replace(/\/$/, "") + "/"];
  if (
    !prefixes.length ||
    prefixes.some(
      (prefix) =>
        !prefix.startsWith("/") ||
        prefix.startsWith("//") ||
        /[?#%\\\s]/u.test(prefix) ||
        prefix.includes("..") ||
        new URL(prefix, base).pathname !== prefix
    )
  )
    throw new Error("INVALID_CONNECTOR_PREFIX");
  const methods = new Set(options.allowedMethods ?? ["GET"]);
  if (!methods.size || [...methods].some((method) => !SAFE_METHODS.has(method)))
    throw new Error("INVALID_CONNECTOR_METHOD");
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? 20_000;
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > DEFAULT_MAX_BYTES ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 60_000
  )
    throw new Error("INVALID_CONNECTOR_LIMIT");

  const canWrite = [...methods].some((method) => method !== "GET");
  return {
    requiresConfirmation: canWrite,
    bindInputToIntent: canWrite,
    // This adapter enforces its configured origin/method/path constraints. Any
    // extra object scopes or conditions require a service-specific adapter.
    validateScopedExecution: (_input, verdict) =>
      verdict.evaluated_capabilities.every(
        (entry) => entry.mode !== "SCOPED" || (!entry.scope.length && !entry.conditions.length)
      ),
    async execute(input: unknown): Promise<HttpConnectorResult> {
      const value = input as HttpConnectorInput;
      if (!value || typeof value.path !== "string" || !value.path.startsWith("/"))
        throw new Error("INVALID_CONNECTOR_PATH");
      const method = value.method ?? "GET";
      if (!methods.has(method)) throw new Error("INVALID_CONNECTOR_METHOD");
      if (
        value.path.length > 4096 ||
        value.path.includes("\\") ||
        [...value.path].some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)
      )
        throw new Error("INVALID_CONNECTOR_PATH");
      const url = new URL(value.path, base);
      if (
        url.username ||
        url.password ||
        url.hash ||
        url.origin !== base.origin ||
        /%(?:2f|5c|25|00)/iu.test(url.pathname) ||
        [...url.searchParams.keys()].some((key) => key.toLowerCase() === "_method") ||
        !prefixes.some(
          (prefix) =>
            url.pathname === prefix ||
            url.pathname.startsWith(prefix.endsWith("/") ? prefix : prefix + "/")
        )
      )
        throw new Error("CONNECTOR_PATH_NOT_ALLOWED");
      const headers: Record<string, string> = Object.create(null) as Record<string, string>;
      // Never forward an authorization header from untrusted input; credentials
      // belong to the vetted transport, not to a model-supplied payload.
      for (const [name, header] of Object.entries(value.headers ?? {})) {
        if (
          !/^[a-zA-Z0-9-]{1,80}$/u.test(name) ||
          typeof header !== "string" ||
          header.length > 4096 ||
          ["\r", "\n", "\u0000"].some((char) => header.includes(char))
        )
          throw new Error("INVALID_CONNECTOR_HEADER");
        const lower = name.toLowerCase();
        if (
          lower.startsWith("x-forwarded-") ||
          lower.startsWith("proxy-") ||
          lower.startsWith("x-kosmora-") ||
          [
            "connection",
            "transfer-encoding",
            "content-length",
            "upgrade",
            "te",
            "trailer",
            "expect",
            "authorization",
            "proxy-authorization",
            "x-api-key",
            "cookie",
            "host",
            "x-http-method-override",
            "x-method-override",
            "x-http-method",
            "forwarded",
            "x-forwarded-host",
            "x-original-url",
            "x-rewrite-url",
            "x-original-uri"
          ].includes(lower)
        )
          continue;
        headers[lower] = header;
      }
      let body: string | undefined;
      if (value.body !== undefined) {
        if (method === "GET") throw new Error("INVALID_CONNECTOR_METHOD");
        body = JSON.stringify(value.body);
        if (body === undefined || new TextEncoder().encode(body).byteLength > 256_000)
          throw new Error("CONNECTOR_REQUEST_TOO_LARGE");
        headers["content-type"] = "application/json";
      }
      const signal = AbortSignal.timeout(timeoutMs);
      const response = await options.fetchImpl(url.toString(), {
        method,
        headers,
        redirect: "error",
        signal,
        ...(body === undefined ? {} : { body })
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error("CONNECTOR_REDIRECT_NOT_ALLOWED");
      }
      if (signal.aborted) {
        await response.body?.cancel().catch(() => undefined);
        signal.throwIfAborted();
      }
      let text: string;
      if (response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let bytes = 0;
        text = "";
        try {
          for (;;) {
            signal.throwIfAborted();
            const next = await reader.read();
            if (next.done) break;
            bytes += next.value.byteLength;
            if (bytes > maxBytes) throw new Error("CONNECTOR_RESPONSE_TOO_LARGE");
            text += decoder.decode(next.value, { stream: true });
          }
          text += decoder.decode();
        } finally {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      } else {
        text = await response.text();
        if (new TextEncoder().encode(text).byteLength > maxBytes)
          throw new Error("CONNECTOR_RESPONSE_TOO_LARGE");
      }
      signal.throwIfAborted();
      return {
        status: response.status,
        ok: response.status >= 200 && response.status < 300,
        body: text
      };
    }
  };
}

/** MCP-style tool descriptor: a namespaced tool call with a JSON payload.
 * The transport is still HTTP-compatible; MCP semantics are expressed as a
 * method/path convention rather than a second runtime. */
export function mcpToolCall(tool: string, args: unknown): HttpConnectorInput {
  if (!/^[a-zA-Z0-9_.-]{1,120}$/.test(tool)) throw new Error("INVALID_MCP_TOOL_NAME");
  return { path: `/tools/${encodeURIComponent(tool)}/call`, method: "POST", body: { args } };
}
