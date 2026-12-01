import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { resolvePublicAddress } from "./research/page-reader.js";

export async function requestPublicMcp(
  input: string | URL | Request,
  init?: RequestInit,
  assertActive = () => {}
) {
  if (
    !(input instanceof URL) ||
    input.protocol !== "https:" ||
    input.username ||
    input.password ||
    input.port ||
    init?.redirect !== "error" ||
    (init.method !== "POST" && init.method !== "DELETE") ||
    (init.body !== undefined && typeof init.body !== "string")
  )
    throw Error("MCP_NETWORK_DENIED");
  const signal = init.signal ?? AbortSignal.timeout(10_000);
  const address = await resolvePublicAddress(input.hostname);
  signal.throwIfAborted();
  assertActive();
  const headers = new Headers(init.headers);
  headers.set("accept-encoding", "identity");
  return new Promise<Response>((resolve, reject) => {
    const req = httpsRequest(
      {
        hostname: input.hostname,
        family: address.family,
        path: input.pathname + input.search,
        method: init.method,
        headers: Object.fromEntries(headers),
        lookup: (_hostname, _opts, done) => done(null, address.address, address.family),
        agent: false,
        signal
      },
      (incoming) => {
        const status = incoming.statusCode ?? 502;
        const encoding = incoming.headers["content-encoding"];
        if ((status >= 300 && status < 400) || (encoding && encoding !== "identity")) {
          incoming.destroy();
          reject(Error("MCP_NETWORK_DENIED"));
          return;
        }
        const body = [204, 205, 304].includes(status)
          ? null
          : (Readable.toWeb(incoming) as ReadableStream<Uint8Array>);
        if (!body) incoming.resume();
        resolve(
          new Response(body, {
            status,
            headers: Object.entries(incoming.headers).flatMap(
              ([name, value]): [string, string][] =>
                value === undefined ? [] : [[name, Array.isArray(value) ? value.join(", ") : value]]
            )
          })
        );
      }
    );
    req.once("error", reject);
    req.end(init.body);
  });
}
