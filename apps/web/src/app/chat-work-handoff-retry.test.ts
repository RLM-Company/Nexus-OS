import { describe, expect, it } from "vitest";
import { isTerminalHandoffError, shouldReplayHandoff } from "./chat-work-handoff-retry";

describe("chat→work handoff lost-response recovery", () => {
  it("replays once after a transport failure", () => {
    expect(shouldReplayHandoff("network", undefined, 0)).toBe(true);
    expect(shouldReplayHandoff("network", undefined, 1)).toBe(false);
  });

  it("replays once after a server error but not after a refusal", () => {
    expect(shouldReplayHandoff("http", 503, 0)).toBe(true);
    expect(shouldReplayHandoff("http", 400, 0)).toBe(false);
    expect(shouldReplayHandoff("http", 409, 0)).toBe(false);
  });

  it("distinguishes definite refusals from transient errors", () => {
    expect(isTerminalHandoffError("WORK_CHAT_SOURCE_UNSUPPORTED")).toBe(true);
    expect(isTerminalHandoffError("PROJECT_INACTIVE")).toBe(true);
    expect(isTerminalHandoffError("RATE_LIMIT")).toBe(false);
    expect(isTerminalHandoffError(undefined)).toBe(false);
  });
});
