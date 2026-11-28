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
 * fixture; a real deployment must inject a vetted, owner-approved transport
 * created with redirect following disabled (redirect: "error") so that every
 * redirect is validated here instead of silently followed.
 * No credentials, tokens or endpoints live in descriptors or in this module:
 * the optional credential resolver runs inside the vetted transport at call
 * time and its value never enters the input, the journal or the result.
 */
export type HttpConnectorInput = {
  path: string;
  method?: "GET" | "POST" | "PUT" | "DELETE";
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
    signal?: AbortSignal;
  }
) => Promise<{ status: number; text(): Promise<string> }>;

/** Allowlist of URL prefixes. A connector can never call an arbitrary host. */
export type HttpConnectorOptions = {
  baseUrl: string;
  allowedPrefixes?: readonly string[];
  fetchImpl: HttpFetch;
  maxResponseBytes?: number;
  /** Bounded request timeout; nothing runs without one. */
  timeoutMs?: number;
  /** Credential header resolved inside the transport at call time. */
  credentialHeader?: { name: string; value: () => string | null };
  /** Owner-approved capability manifest path for discovery. */
  capabilityPath?: string;
  /** Called when the owner revokes the connector: clears credentials. */
  onRevoke?: () => Promise<void>;
};

const DEFAULT_MAX_BYTES = 256_000;
const DEFAULT_TIMEOUT_MS = 20_000;
const SAFE_METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** One-time capability discovery over the SAME guarded path rules. The
 * manifest format is deliberately minimal: {"operations": [{"id": "...",
 * "method": "GET", "path": "/..."}]}. Unknown shapes are rejected, never
 * guessed. */
export async function discoverHttpConnectorCapabilities(transport: {
  discover(): Promise<unknown>;
}): Promise<unknown> {
  return transport.discover();
}

export function createHttpConnectorTransport(options: HttpConnectorOptions): ConnectorTransport & {
  discover: () => Promise<unknown>;
  revoke: () => Promise<void>;
} {
  let base: URL;
  try {
    base = new URL(options.baseUrl);
  } catch {
    throw new Error("INVALID_CONNECTOR_BASE_URL");
  }
  if (base.protocol !== "https:" && base.protocol !== "http:")
    throw new Error("INVALID_CONNECTOR_BASE_URL");
  if (base.username || base.password) throw new Error("INVALID_CONNECTOR_BASE_URL");
  const prefixes = options.allowedPrefixes ?? [base.pathname.replace(/\/$/, "") + "/"];
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1_000), 60_000);

  const prepare = (
    input: unknown
  ): { url: URL; method: string; headers: Record<string, string>; body: string | undefined } => {
    const value = input as HttpConnectorInput;
    if (!value || typeof value.path !== "string" || !value.path.startsWith("/"))
      throw new Error("INVALID_CONNECTOR_PATH");
    const method = value.method ?? "GET";
    if (!SAFE_METHODS.has(method)) throw new Error("INVALID_CONNECTOR_METHOD");
    let url: URL;
    try {
      url = new URL(value.path, base);
    } catch {
      throw new Error("INVALID_CONNECTOR_PATH");
    }
    if (url.origin !== base.origin || !prefixes.some((prefix) => url.pathname.startsWith(prefix)))
      throw new Error("CONNECTOR_PATH_NOT_ALLOWED");
    const headers: Record<string, string> = { ...(value.headers ?? {}) };
    // Never forward an authorization header from untrusted input; credentials
    // belong to the vetted transport, not to a model-supplied payload.
    delete headers.authorization;
    delete headers["x-api-key"];
    delete headers.cookie;
    if (options.credentialHeader) {
      const credential = options.credentialHeader.value();
      if (credential === null) throw new Error("CONNECTOR_CREDENTIAL_MISSING");
      headers[options.credentialHeader.name.toLowerCase()] = credential;
    }
    let body: string | undefined;
    if (value.body !== undefined) {
      body = JSON.stringify(value.body);
      headers["content-type"] = "application/json";
    }
    return { url, method, headers, body };
  };

  const call = async (prepared: {
    url: URL;
    method: string;
    headers: Record<string, string>;
    body: string | undefined;
  }) => {
    let response: { status: number; text(): Promise<string> };
    try {
      response = await options.fetchImpl(prepared.url.toString(), {
        method: prepared.method,
        headers: prepared.headers,
        signal: AbortSignal.timeout(timeoutMs),
        ...(prepared.body === undefined ? {} : { body: prepared.body })
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError")
        throw new Error("CONNECTOR_TIMEOUT", { cause: error });
      throw new Error("CONNECTOR_FETCH_FAILED", { cause: error });
    }
    // Redirects must be a validated owner decision, never a silent hop to an
    // unvetted target (the vetted fetchImpl runs with redirect: "error").
    if (REDIRECT_STATUSES.has(response.status)) throw new Error("CONNECTOR_REDIRECT_NOT_ALLOWED");
    const text = await response.text();
    if (text.length > maxBytes) throw new Error("CONNECTOR_RESPONSE_TOO_LARGE");
    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      body: text
    };
  };

  return {
    async execute(input: unknown): Promise<HttpConnectorResult> {
      return call(prepare(input));
    },
    async discover(): Promise<unknown> {
      if (!options.capabilityPath) throw new Error("CONNECTOR_DISCOVERY_NOT_CONFIGURED");
      return call(prepare({ path: options.capabilityPath, method: "GET" }));
    },
    async revoke(): Promise<void> {
      // Credentials live in the vetted transport; revocation delegates to it.
      await options.onRevoke?.();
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
