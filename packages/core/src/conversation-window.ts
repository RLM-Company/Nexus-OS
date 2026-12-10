import type { ModelMessage } from "@cosmora/contracts";

export class ContextTooLargeError extends Error {
  constructor() {
    super(
      "Последнее сообщение и материалы превышают размер контекста. Сократите текст или число файлов."
    );
  }
}
const utf8 = new TextEncoder();
export const estimateMessageTokens = (message: ModelMessage): number =>
  utf8.encode(message.content).length + 8 + (message.images?.length ?? 0) * 16384;
export const estimateInputTokensUpperBound = (messages: ModelMessage[]): number =>
  messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
export const DEFAULT_CONTEXT_BUDGET = 28000;
const HISTORY_WARNING =
  "\nРанние сообщения не вошли в текущий контекст. Не утверждай, что помнишь их содержание; при необходимости попроси уточнение.";
const HISTORY_WARNING_BYTES = utf8.encode(HISTORY_WARNING).length;
export const HISTORY_RESERVE = Math.max(256, HISTORY_WARNING_BYTES);

/** Legacy standalone callers keep their old budget; production uses its selected route. */
export function modelInputContextBudget(
  contextWindowTokens: number | undefined,
  maxOutputTokens: number
): number {
  if (contextWindowTokens === undefined) return DEFAULT_CONTEXT_BUDGET;
  if (
    !Number.isSafeInteger(contextWindowTokens) ||
    contextWindowTokens < 1 ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1
  )
    throw new Error("Invalid model context window");
  // Leave room for the live clock and owner profile/Relay framing added after packing.
  const reserve = Math.min(4096, Math.floor(contextWindowTokens / 10));
  const available = contextWindowTokens - maxOutputTokens - reserve;
  if (available < 512)
    throw new Error("Model context window cannot fit the configured output reservation");
  return available;
}

export function conversationWindow(
  prefix: ModelMessage[],
  conversation: ModelMessage[],
  budget = DEFAULT_CONTEXT_BUDGET
): ModelMessage[] {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError("Invalid context budget");
  const prefixSize = estimateInputTokensUpperBound(prefix);
  if (prefixSize > budget) throw new ContextTooLargeError();
  let remaining = budget - prefixSize - HISTORY_RESERVE;
  let selectedSize = 0;
  let end = conversation.length;
  const selected: { start: number; end: number; size: number }[] = [];
  // Only visit the newest groups until the first one cannot fit. Never build
  // an array of every historical turn or encode the rest of a discarded turn.
  while (end > 0) {
    let start = end - 1;
    let size = 0;
    for (;;) {
      size += estimateMessageTokens(conversation[start]!);
      if (size > remaining || start === 0 || conversation[start]!.role === "user") break;
      start--;
    }
    if (size > remaining) {
      if (!selected.length) throw new ContextTooLargeError();
      break;
    }
    selected.push({ start, end, size });
    selectedSize += size;
    remaining -= size;
    end = start;
  }
  if (end > 0 && prefix[0]?.role === "system") {
    prefix = prefix.map((message, index) =>
      index === 0 ? { ...message, content: message.content + HISTORY_WARNING } : message
    );
    while (prefixSize + selectedSize + HISTORY_WARNING_BYTES > budget) {
      if (selected.length <= 1) throw new ContextTooLargeError();
      selectedSize -= selected.pop()!.size;
    }
  }
  return [...prefix, ...conversation.slice(selected.at(-1)?.start ?? conversation.length)];
}
