import { isolatedTls } from "./custom-connector-isolation.js";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { CustomRequestPlan } from "./custom-connector-request.js";

const safeOctets = (address: string) => {
  if (isIP(address) !== 4) return false;
  const [a, b, c] = address.split(".").map(Number);
  // Conservative IPv4-only first slice. Reject special-use ranges, including
  // private, loopback, link-local, CGNAT, benchmarking, documentation,
  // multicast and reserved ranges. IPv6 is intentionally unsupported.
  return !(
    a === undefined ||
    b === undefined ||
    c === undefined ||
    a === 0 ||
    a === 10 ||
    a === 127 ||
    address === "168.63.129.16" ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
};

export function selectPublicConnectorAddress(
  addresses: readonly { address: string; family: number }[]
) {
  if (
    !addresses.length ||
    addresses.length > 32 ||
    addresses.some((item) => item.family !== 4 || !safeOctets(item.address))
  )
    throw Error("CUSTOM_DESTINATION_NOT_PUBLIC");
  return addresses[0]!.address;
}

type Credential =
  | { kind: "none" }
  | { kind: "bearer"; value: string }
  | { kind: "api_key"; name: string; value: string };
// Only strong, bounded validators obtained from the server can guard a write.
// Wildcards, lists, unsafe bytes and weak cache validators are never forwarded.
export function usableVersion(value: unknown): value is string {
  return typeof value === "string" && /^"[!#-~]{1,256}"$/u.test(value);
}
type Result = { status: number; body: unknown; etag?: string };
type TransportInput = {
  ifMatch?: string;
  plan: CustomRequestPlan;
  approvedBaseUrl: string;
  credential: Credential;
  assertActive: () => void;
  signal: AbortSignal;
};

export function connectorCredentialHeaders(credential: Credential) {
  const headers: Record<string, string> = {
    accept: "application/json",
    "user-agent": "Kosmora/1.0"
  };
  if (credential.kind === "none") return headers;
  if (!/^[\x21-\x7e]{1,8192}$/u.test(credential.value)) throw Error("CUSTOM_CREDENTIAL_INVALID");
  if (credential.kind === "bearer") headers.authorization = "Bearer " + credential.value;
  else if (credential.kind === "api_key") {
    const name = credential.name.toLowerCase();
    // Only conventional API-key header names, not arbitrary hop-by-hop or
    // request override headers. Further auth schemes require separate review.
    if (
      !/^(?:x-api-key|api-key|x-auth-token|x-access-token|x-[a-z0-9-]{1,40}-api-key)$/u.test(name)
    )
      throw Error("CUSTOM_CREDENTIAL_HEADER_UNSUPPORTED");
    headers[name] = credential.value;
  } else throw Error("CUSTOM_CREDENTIAL_INVALID");
  return headers;
}

/** Narrow HTTPS transport primitive, not registered as a live tool.
 * Resolve only IPv4, reject special-use addresses, pin the chosen IP into
 * the actual TLS connection while preserving hostname/SNI verification.
 * No agent reuse, proxies, redirects, retries or cookies. Deployment also
 * needs a separately enforced network egress boundary and reviewed policy.
 */
export function executeCustomHttpsRequest(input: TransportInput) {
  return request(input, false);
}

export function executeIsolatedHttpsRequest(input: TransportInput) {
  return request(input, true);
}

async function request(input: TransportInput, isolated: boolean): Promise<Result> {
  const url = new URL(input.plan.url);
  const base = new URL(input.approvedBaseUrl);
  const prefix = base.pathname.replace(/\/$/u, "");
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    url.origin !== base.origin ||
    !url.pathname.startsWith(prefix + "/") ||
    isIP(url.hostname.replace(/^\[|\]$/gu, "")) !== 0 ||
    !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(input.plan.method) ||
    (input.plan.method === "GET" && input.plan.body !== undefined) ||
    url.href.length > 8192 ||
    Buffer.byteLength(input.plan.body ?? "") > 64_000
  )
    throw Error("CUSTOM_DESTINATION_NOT_APPROVED");
  const headers = connectorCredentialHeaders(input.credential);
  if (input.ifMatch !== undefined) {
    if (!usableVersion(input.ifMatch) || !["PUT", "PATCH"].includes(input.plan.method))
      throw Error("CUSTOM_VERSION_INVALID");
    headers["if-match"] = input.ifMatch;
  }
  if (input.plan.body !== undefined) {
    headers["content-type"] = "application/json";
    headers["content-length"] = String(Buffer.byteLength(input.plan.body));
  }
  input.assertActive();
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(10_000)]);
  signal.throwIfAborted();
  // DNS lookup itself cannot be cancelled by node:dns.lookup; the abort race
  // prevents a late result from ever creating an HTTP request.
  let onAbort: (() => void) | undefined;
  const addresses = await Promise.race([
    lookup(url.hostname, { family: 4, all: true }),
    new Promise<never>((_, reject) => {
      onAbort = () => reject(Error("CUSTOM_REQUEST_ABORTED"));
      signal.addEventListener("abort", onAbort, { once: true });
    })
  ]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
  const address = selectPublicConnectorAddress(addresses);
  input.assertActive();
  signal.throwIfAborted();
  return new Promise<Result>((resolve, reject) => {
    const req = httpsRequest(
      {
        // Connecting directly to the vetted IP avoids a second DNS lookup.
        hostname: isolated ? "no-direct-connector.invalid" : address,
        servername: url.hostname,
        port: 443,
        method: input.plan.method,
        path: url.pathname + url.search,
        headers: { ...headers, host: url.hostname },
        ...(isolated
          ? { createConnection: () => isolatedTls(address, url.hostname, signal) }
          : { agent: false as const }),
        rejectUnauthorized: true,
        signal,
        maxHeaderSize: 16_384
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (input.ifMatch && status === 412) {
          response.destroy();
          resolve({ status, body: null });
          return;
        }
        const type = response.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
        if (status < 200 || status >= 300 || (status !== 204 && type !== "application/json")) {
          response.destroy();
          reject(Error("CUSTOM_REMOTE_RESULT_UNVERIFIED"));
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        response.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 256_000) {
            response.destroy(Error("CUSTOM_RESPONSE_LIMIT"));
            return;
          }
          chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("aborted", () => reject(Error("CUSTOM_REMOTE_RESULT_UNVERIFIED")));
        response.on("end", () => {
          try {
            signal.throwIfAborted();
            input.assertActive();
            const raw = Buffer.concat(chunks).toString("utf8");
            if (input.credential.kind !== "none" && raw.includes(input.credential.value))
              throw Error("CUSTOM_REMOTE_CREDENTIAL_ECHO");
            const body: unknown = status === 204 && raw.length === 0 ? null : JSON.parse(raw);
            if (
              input.credential.kind !== "none" &&
              JSON.stringify(body).includes(input.credential.value)
            )
              throw Error("CUSTOM_REMOTE_CREDENTIAL_ECHO");
            // Node can collapse duplicate ETag headers to the first value.
            // A conditional update requires a single unambiguous validator.
            const tags = response.headersDistinct.etag;
            const tag = tags?.length === 1 ? tags[0] : undefined;
            const usable =
              status === 200 &&
              input.plan.method === "GET" &&
              usableVersion(tag) &&
              (input.credential.kind === "none" || !tag.includes(input.credential.value));
            resolve({ status, body, ...(usable ? { etag: tag } : {}) });
          } catch {
            reject(Error("CUSTOM_REMOTE_RESULT_UNVERIFIED"));
          }
        });
      }
    );
    req.on("error", reject);
    try {
      input.assertActive();
      signal.throwIfAborted();
      req.end(input.plan.body);
    } catch (error) {
      req.destroy();
      reject(error instanceof Error ? error : Error("CUSTOM_REQUEST_ABORTED"));
    }
  });
}
