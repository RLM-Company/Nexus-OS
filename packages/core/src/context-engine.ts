import type { ContextMemoryBundle, ModelMessage } from "@cosmora/contracts";
import {
  assertContextMemoryComplete,
  CONTEXT_MEMORY_RULES,
  fitContextMemory,
  MemoryContextIncompleteError
} from "./context-memory.js";
import {
  conversationWindow,
  estimateInputTokensUpperBound,
  HISTORY_RESERVE
} from "./conversation-window.js";

export interface ContextAllocation {
  input_upper_bound: number;
  input_budget: number;
  history_messages: number;
  omitted_history_messages: number;
  memory_items: number;
  memory_bytes: number;
}

/**
 * One deterministic allocator for ordinary chat. The current request is indivisible.
 * Retain up to two preceding complete dialogue turns before optional recall.
 * Mandatory evidence outranks older dialogue; if it cannot coexist even with the
 * current turn, fail before dispatch instead of silently dropping a constraint.
 * Memory remains literal user-data JSON with the existing provenance/receipt.
 */
export function packConversationContext(options: {
  prefix: ModelMessage[];
  conversation: ModelMessage[];
  memory: ContextMemoryBundle | undefined;
  inputBudget: number;
  query?: string | undefined;
}): {
  messages: ModelMessage[];
  memory: ContextMemoryBundle | undefined;
  allocation: ContextAllocation;
} {
  const { prefix, conversation, memory, inputBudget, query } = options;
  assertContextMemoryComplete(memory);
  const baseline = conversationWindow(prefix, conversation, inputBudget);
  const result = (messages: ModelMessage[], included: ContextMemoryBundle | undefined) => ({
    messages,
    memory: included,
    allocation: {
      input_upper_bound: estimateInputTokensUpperBound(messages),
      input_budget: inputBudget,
      history_messages: messages.length - prefix.length,
      omitted_history_messages: conversation.length - (messages.length - prefix.length),
      memory_items: included?.items.length ?? 0,
      memory_bytes: included?.bytes ?? 0
    }
  });
  if (!memory?.items.length) return result(baseline, undefined);
  const index = conversation.findLastIndex((message) => message.role === "user");
  if (index < 0) {
    // A renderer without a user turn cannot truthfully carry recalled data.
    if (memory.items.some((item) => item.priority || item.memory_kind === "constraint"))
      throw new MemoryContextIncompleteError();
    return result(baseline, undefined);
  }
  const framing = CONTEXT_MEMORY_RULES + "\n\n\nТекущее сообщение:\n";
  const framingBytes = new TextEncoder().encode(framing).length;
  const capacity = inputBudget - estimateInputTokensUpperBound(prefix) - HISTORY_RESERVE;
  const currentSize = estimateInputTokensUpperBound(conversation.slice(index));
  const tailSizes = [currentSize];
  // Scan at most two prior user turns; don't skip over an oversized turn.
  let start = index;
  for (let cursor = index - 1; cursor >= 0 && tailSizes.length < 3; cursor--) {
    if (conversation[cursor]!.role !== "user") continue;
    const size =
      tailSizes.at(-1)! + estimateInputTokensUpperBound(conversation.slice(cursor, start));
    if (size > capacity) break;
    tailSizes.push(size);
    start = cursor;
  }
  for (let i = tailSizes.length - 1; i >= 0; i--) {
    let fitted: ContextMemoryBundle | undefined;
    try {
      fitted = fitContextMemory(memory, capacity - tailSizes[i]! - framingBytes, query);
    } catch (error) {
      if (!(error instanceof MemoryContextIncompleteError) || i === 0) throw error;
      continue;
    }
    if (!fitted) return result(baseline, undefined);
    const enriched = [...conversation];
    enriched[index] = {
      ...conversation[index]!,
      content:
        CONTEXT_MEMORY_RULES +
        "\n" +
        JSON.stringify(fitted) +
        "\n\nТекущее сообщение:\n" +
        conversation[index]!.content
    };
    return result(conversationWindow(prefix, enriched, inputBudget), fitted);
  }
  throw new MemoryContextIncompleteError();
}
