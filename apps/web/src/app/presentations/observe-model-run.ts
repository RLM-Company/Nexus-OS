export async function observePresentationRun(runId: string, signal: AbortSignal): Promise<void> {
  const response = await fetch(`/api/v1/chat-runs/${encodeURIComponent(runId)}/events`, {
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)])
  });
  if (!response.ok || !response.body) throw Error("Не удалось подключиться к заданию.");
  const reader = response.body.getReader();
  try {
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value?.length ?? 0;
      if (total > 2_000_000) {
        await reader.cancel();
        throw Error("Ответ слишком большой. Проверьте статус задания.");
      }
    }
  } finally {
    reader.releaseLock();
  }
}
