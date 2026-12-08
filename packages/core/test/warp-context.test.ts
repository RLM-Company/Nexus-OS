import { expect, it, vi } from "vitest";
import type { ModelMessage } from "@cosmora/contracts";
import {
  conversationWindow,
  ContextTooLargeError,
  estimateInputTokensUpperBound
} from "../src/conversation-window.js";
it("does not encode the discarded history and preserves the latest complete turns", () => {
  const older = Array.from({ length: 2000 }, (_, i): ModelMessage => ({
    role: i % 2 ? "assistant" : "user",
    content: "OLD " + String(i) + " " + "x".repeat(100)
  }));
  const current: ModelMessage[] = [
    { role: "user", content: "Recent question" },
    { role: "assistant", content: "Recent answer" },
    { role: "user", content: "Current" }
  ];
  const prefix: ModelMessage[] = [{ role: "system", content: "System" }];
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  try {
    const result = conversationWindow(prefix, [...older, ...current], 350);
    expect(result.slice(1)).toEqual(current);
    expect(result[0]?.content).toContain("Ранние сообщения");
    expect(encode.mock.calls.length).toBeLessThan(12);
    expect(estimateInputTokensUpperBound(result)).toBeLessThanOrEqual(350);
  } finally {
    encode.mockRestore();
  }
});
it("handles an oversized final group and leading non-user messages without splitting", () => {
  expect(() =>
    conversationWindow(
      [],
      [
        { role: "user", content: "question" },
        { role: "assistant", content: "x".repeat(1000) }
      ],
      500
    )
  ).toThrow(ContextTooLargeError);
  const leading: ModelMessage[] = [
    { role: "assistant", content: "hello" },
    { role: "assistant", content: "again" },
    { role: "user", content: "new" }
  ];
  expect(conversationWindow([], leading, 1000)).toEqual(leading);
  expect(conversationWindow([], [], 0)).toEqual([]);
});
