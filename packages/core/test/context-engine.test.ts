import { describe, expect, it } from "vitest";
import type { ContextMemoryBundle, ModelMessage } from "@cosmora/contracts";
import { packConversationContext } from "../src/context-engine.js";
import { MemoryContextIncompleteError } from "../src/context-memory.js";
import { estimateInputTokensUpperBound, ContextTooLargeError } from "../src/conversation-window.js";
import { ChatService } from "../src/chat.js";

const prefix: ModelMessage[] = [{ role: "system", content: "Safe system." }];
const dialogue: ModelMessage[] = [
  { role: "user", content: "Earlier question" },
  { role: "assistant", content: "a".repeat(3000) },
  { role: "user", content: "Recent decision" },
  { role: "assistant", content: "b".repeat(3000) },
  { role: "user", content: "Continue from the recent decision" }
];
const bundle = (priority = false): ContextMemoryBundle => ({
  format: "kosmora.context-memory.v1",
  target: { kind: "chat", id: "chat" },
  items: [
    {
      reference: "M:fact",
      kind: "memory",
      title: "Old fact",
      text: "x".repeat(5000),
      source: null,
      excerpt_only: false,
      priority
    }
  ],
  omitted: 0,
  priority_omitted: 0,
  bytes: 0,
  budget_bytes: 8000,
  retrieval: "lexical"
});

describe("Context Engine dialogue allocation", () => {
  it("does not evict recent complete turns for optional memory", () => {
    const result = packConversationContext({
      prefix,
      conversation: dialogue,
      memory: bundle(),
      inputBudget: 11000
    });
    expect(result.memory).toBeUndefined();
    expect(result.messages.slice(1)).toEqual(dialogue);
    expect(result.allocation.omitted_history_messages).toBe(0);
  });
  it("gives mandatory constraints precedence over old dialogue", () => {
    const result = packConversationContext({
      prefix,
      conversation: dialogue,
      memory: bundle(true),
      inputBudget: 11000
    });
    expect(result.memory?.items[0]?.reference).toBe("M:fact");
    expect(result.messages.at(-1)?.content).toContain(dialogue.at(-1)!.content);
    expect(result.messages.some((m) => m.content === "b".repeat(3000))).toBe(true);
    expect(result.messages.some((m) => m.content === "a".repeat(3000))).toBe(false);
    expect(result.allocation.omitted_history_messages).toBe(2);
    expect(result.allocation.memory_bytes).toBe(Buffer.byteLength(JSON.stringify(result.memory)));
    expect(estimateInputTokensUpperBound(result.messages)).toBeLessThanOrEqual(11000);
  });
  it("blocks a required memory packet that cannot fit, without cutting the current request", () => {
    expect(() =>
      packConversationContext({
        prefix,
        conversation: dialogue,
        memory: bundle(true),
        inputBudget: 3000
      })
    ).toThrow(MemoryContextIncompleteError);
    expect(() =>
      packConversationContext({
        prefix,
        conversation: [{ role: "user", content: "q".repeat(6000) }],
        memory: undefined,
        inputBudget: 3000
      })
    ).toThrow(ContextTooLargeError);
    expect(() =>
      packConversationContext({
        prefix,
        conversation: [{ role: "assistant", content: "no user" }],
        memory: bundle(true),
        inputBudget: 11000
      })
    ).toThrow(MemoryContextIncompleteError);
  });
  it("checks a single recalled target even when no compaction bundle is present", () => {
    const service = new ChatService({
      preferredProvider: "mock",
      preferredModelAlias: "chat",
      fallbackAllowed: false
    });
    expect(() =>
      service.buildRequest({
        chatId: "different",
        runId: "run",
        messages: [],
        recalledMemory: bundle()
      })
    ).toThrow("MEMORY_TARGET_MISMATCH");
  });
});
