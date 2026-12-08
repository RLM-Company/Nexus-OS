export type LiveResponseStatus = "pending" | "streaming" | "completed" | "failed" | "cancelled";

type LiveMessage = {
  id: string;
  run_id: string | null;
  role: string;
  content: string;
  status: LiveResponseStatus;
};

/** A delta is evidence of streaming, never completion. Do not revive a terminal message. */
export function applyLiveDelta<T extends LiveMessage>(
  messages: T[],
  runId: string,
  messageId: string,
  content: string
): T[] {
  return messages.map((message) =>
    message.id === messageId &&
    message.run_id === runId &&
    message.role === "assistant" &&
    (message.status === "pending" || message.status === "streaming")
      ? {
          ...message,
          status: "streaming",
          content: content.length >= message.content.length ? content : message.content
        }
      : message
  );
}

/** Only an authoritative terminal event can mark a partial answer interrupted. */
export function markLiveTerminal<T extends LiveMessage>(
  messages: T[],
  runId: string,
  phase: "failed" | "cancelled"
): T[] {
  return messages.map((message) =>
    message.run_id === runId &&
    message.role === "assistant" &&
    (message.status === "pending" || message.status === "streaming")
      ? { ...message, status: phase }
      : message
  );
}

export function liveResponseLabel(status: LiveResponseStatus, hasText: boolean): string | null {
  if (status === "streaming") return "Ответ поступает · ещё не завершён";
  if (status === "failed") return hasText ? "Незавершённый ответ · ошибка" : "Ответ не получен";
  if (status === "cancelled")
    return hasText ? "Незавершённый ответ · остановлен" : "Генерация остановлена";
  return null;
}
