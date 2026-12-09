export type TerminalRunObservation = {
  runId: string;
  phase: "completed" | "failed" | "cancelled";
};

type RunMessage = {
  run_id: string | null;
  role: string;
  status: "pending" | "streaming" | "completed" | "failed" | "cancelled";
};

type RestoredRunState = {
  phase: "idle" | "queued" | "running" | "streaming" | TerminalRunObservation["phase"];
  activeRunId: string | null;
};

export const restoredRunState = (
  messages: readonly RunMessage[],
  terminal: TerminalRunObservation | null = null
): RestoredRunState => {
  const activeAssistant = messages.find(
    (message) =>
      message.role === "assistant" &&
      message.run_id !== terminal?.runId &&
      (message.status === "pending" || message.status === "streaming")
  );
  if (activeAssistant?.run_id)
    return {
      phase: activeAssistant.status === "pending" ? "running" : "streaming",
      activeRunId: activeAssistant.run_id
    };
  const answered = new Set(
    messages.filter((message) => message.role === "assistant").map((message) => message.run_id)
  );
  const queued = messages.find(
    (message) =>
      message.role === "user" &&
      message.run_id &&
      message.run_id !== terminal?.runId &&
      !answered.has(message.run_id)
  );
  if (queued?.run_id) return { phase: "queued", activeRunId: queued.run_id };
  const latestRunMessage = [...messages].reverse().find((message) => message.run_id !== null);
  if (!latestRunMessage?.run_id) return { phase: "idle", activeRunId: null };
  const runId = latestRunMessage.run_id;
  // A history read may lag the authoritative terminal event, or have no
  // assistant at all when generation was cancelled before it started.
  if (terminal?.runId === runId) return { phase: terminal.phase, activeRunId: null };

  const latestRunMessages = messages.filter((message) => message.run_id === runId);
  const assistant = [...latestRunMessages]
    .reverse()
    .find((message) => message.role === "assistant");
  if (!assistant) {
    return latestRunMessages.some((message) => message.role === "user")
      ? { phase: "queued", activeRunId: runId }
      : { phase: "idle", activeRunId: null };
  }
  if (assistant.status === "pending") return { phase: "running", activeRunId: runId };
  if (assistant.status === "streaming") return { phase: "streaming", activeRunId: runId };
  if (assistant.status === "completed") return { phase: "completed", activeRunId: null };
  if (assistant.status === "failed") return { phase: "failed", activeRunId: null };
  return { phase: "cancelled", activeRunId: null };
};
