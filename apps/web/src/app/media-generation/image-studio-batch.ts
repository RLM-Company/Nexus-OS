export type BatchMode = "variations" | "batch" | "series";
export const BATCH_LIMIT = 8;
export function buildImageBatch(
  mode: BatchMode,
  prompt: string,
  lines: string,
  count: number
): string[] {
  const base = prompt.trim();
  if (!Number.isSafeInteger(count) || count < 1 || count > BATCH_LIMIT)
    throw Error("INVALID_BATCH_COUNT");
  const items = lines
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const prompts =
    mode === "variations"
      ? Array.from({ length: count }, () => base)
      : mode === "series"
        ? items.map((line) => `${base}\nСцена: ${line}`)
        : items;
  if (
    !prompts.length ||
    prompts.length > BATCH_LIMIT ||
    prompts.some((p) => !p.trim() || p.length > 2000) ||
    ((mode === "variations" || mode === "series") && !base)
  )
    throw Error("INVALID_BATCH_PROMPTS");
  return prompts;
}
export function batchRequestId(batchId: string, index: number): string {
  if (
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(batchId) ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= BATCH_LIMIT
  )
    throw Error("INVALID_BATCH_ID");
  return `studio2-${batchId}-${index}`;
}
