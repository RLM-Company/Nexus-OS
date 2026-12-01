export const GOOGLE_SERVICES_FLOW_KEY = "kosmora.google-services.connection.v1";
const STATE = /^[A-Za-z0-9_-]{43}$/;
const CONNECTION_ID = /^[0-9a-f-]{36}$/;

export type ServiceFlow = {
  service: "gmail" | "calendar";
  connectionId: string;
  state: string;
};

/** Validate the server's connect response before remembering it, then store the
 * per-tab binding needed by the callback. Nothing here is a provider token. */
export function rememberServiceFlow(
  storage: Pick<Storage, "setItem" | "removeItem">,
  input: {
    service: string;
    authorizationUrl: string;
    state: string;
    connectionId: string;
  }
): string {
  if (input.service !== "gmail" && input.service !== "calendar") throw Error("SERVICE_UNKNOWN");
  let url: URL;
  try {
    url = new URL(input.authorizationUrl);
  } catch {
    throw Error("SERVICE_INVALID_RESPONSE");
  }
  if (
    url.origin !== "https://accounts.google.com" ||
    url.pathname !== "/o/oauth2/v2/auth" ||
    url.searchParams.get("state") !== input.state ||
    !STATE.test(input.state) ||
    !CONNECTION_ID.test(input.connectionId)
  )
    throw Error("SERVICE_INVALID_RESPONSE");
  storage.removeItem(GOOGLE_SERVICES_FLOW_KEY);
  const flow: ServiceFlow = {
    service: input.service,
    connectionId: input.connectionId,
    state: input.state
  };
  storage.setItem(GOOGLE_SERVICES_FLOW_KEY, JSON.stringify(flow));
  return url.href;
}

export type ServiceCallback =
  { kind: "callback"; state: string; code: string } | { kind: "error"; message: string };

/** Parse the callback fragment the Google redirect produced. The service is`r`n * resolved by the caller from the remembered flow, not from the fragment. */
export function consumeServiceCallback(fragment: string): ServiceCallback | null {
  const hash = fragment.replace(/^#/, "");
  if (!hash.startsWith("google-services=")) return null;
  const payload = hash.slice("google-services=".length);
  if (payload.startsWith("error:")) {
    return {
      kind: "error",
      message: decodeURIComponent(payload.slice("error:".length)).slice(0, 64)
    };
  }
  if (!payload.startsWith("callback:")) return null;
  const rest = payload.slice("callback:".length);
  const separator = rest.indexOf(":");
  if (separator <= 0) throw Error("SERVICE_AUTH_FAILED");
  const state = decodeURIComponent(rest.slice(0, separator));
  const code = decodeURIComponent(rest.slice(separator + 1));
  if (!STATE.test(state) || !code || code.length > 2048) throw Error("SERVICE_AUTH_FAILED");
  return { kind: "callback", state, code };
}

/** Read and clear the remembered flow for a finishing service. */
export function takeServiceFlow(
  storage: Pick<Storage, "getItem" | "removeItem">,
  service: "gmail" | "calendar"
): ServiceFlow | null {
  const raw = storage.getItem(GOOGLE_SERVICES_FLOW_KEY);
  if (!raw) return null;
  storage.removeItem(GOOGLE_SERVICES_FLOW_KEY);
  try {
    const value: unknown = JSON.parse(raw);
    if (
      !value ||
      typeof value !== "object" ||
      !("service" in value) ||
      !("connectionId" in value) ||
      !("state" in value) ||
      (value as ServiceFlow).service !== service ||
      !CONNECTION_ID.test((value as ServiceFlow).connectionId) ||
      !STATE.test((value as ServiceFlow).state)
    )
      return null;
    return value as ServiceFlow;
  } catch {
    return null;
  }
}
