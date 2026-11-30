import { describe, expect, it } from "vitest";
import {
  consumeServiceCallback,
  rememberServiceFlow,
  takeServiceFlow,
  type ServiceFlow
} from "./google-services-flow";

const STATE = "s".repeat(43);
const CONNECTION_ID = "01234567-89ab-cdef-0123-456789abcdef";
const AUTH_URL =
  "https://accounts.google.com/o/oauth2/v2/auth?client_id=c&response_type=code&scope=gmail&state=" +
  STATE +
  "&redirect_uri=https%3A%2F%2Fapp.test%2Fcallback";

const memory = () => {
  const store = new Map<string, string>();
  return {
    setItem: (key: string, value: string) => void store.set(key, value),
    getItem: (key: string) => store.get(key) ?? null,
    removeItem: (key: string) => void store.delete(key)
  };
};

describe("google services browser flow", () => {
  it("validates the connect response and remembers the per-tab binding", () => {
    const storage = memory();
    const url = rememberServiceFlow(storage, {
      service: "gmail",
      authorizationUrl: AUTH_URL,
      state: STATE,
      connectionId: CONNECTION_ID
    });
    expect(url).toContain("accounts.google.com");
    const flow = takeServiceFlow(storage, "gmail");
    expect(flow).toEqual({ service: "gmail", connectionId: CONNECTION_ID, state: STATE });
    // Consumed once.
    expect(takeServiceFlow(storage, "gmail")).toBeNull();
  });

  it("refuses a tampered authorization URL, state or connection id", () => {
    const storage = memory();
    expect(() =>
      rememberServiceFlow(storage, {
        service: "gmail",
        authorizationUrl: "https://evil.test/oauth?state=" + STATE,
        state: STATE,
        connectionId: CONNECTION_ID
      })
    ).toThrow("SERVICE_INVALID_RESPONSE");
    expect(() =>
      rememberServiceFlow(storage, {
        service: "gmail",
        authorizationUrl: AUTH_URL,
        state: "short",
        connectionId: CONNECTION_ID
      })
    ).toThrow("SERVICE_INVALID_RESPONSE");
    expect(() =>
      rememberServiceFlow(storage, {
        service: "unknown",
        authorizationUrl: AUTH_URL,
        state: STATE,
        connectionId: CONNECTION_ID
      })
    ).toThrow("SERVICE_UNKNOWN");
    expect(storage.getItem("kosmora.google-services.connection.v1")).toBeNull();
  });

  it("parses the callback fragment and refuses tampered payloads", () => {
    const callback = consumeServiceCallback(
      `#google-services=callback:${encodeURIComponent(STATE)}:${encodeURIComponent("auth-code")}`
    );
    expect(callback).toEqual({ kind: "callback", state: STATE, code: "auth-code" });
    expect(consumeServiceCallback("#google-services=error:access_denied")).toEqual({
      kind: "error",
      message: "access_denied"
    });
    expect(consumeServiceCallback("#drive-storage")).toBeNull();
    expect(() => consumeServiceCallback("#google-services=callback:short:code")).toThrow(
      "SERVICE_AUTH_FAILED"
    );
    expect(() => consumeServiceCallback("#google-services=callback:noseparator")).toThrow(
      "SERVICE_AUTH_FAILED"
    );
  });

  it("takes the flow only for the matching service", () => {
    const storage = memory();
    storage.setItem(
      "kosmora.google-services.connection.v1",
      JSON.stringify({
        service: "calendar",
        connectionId: CONNECTION_ID,
        state: STATE
      } satisfies ServiceFlow)
    );
    expect(takeServiceFlow(storage, "gmail")).toBeNull();
    // Consumed even when the service does not match: one attempt per flow.
    expect(storage.getItem("kosmora.google-services.connection.v1")).toBeNull();
  });
});
