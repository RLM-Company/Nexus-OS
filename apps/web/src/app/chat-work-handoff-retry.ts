/**
 * Pure decision for a lost chat→work handoff response. The POST is idempotent
 * by a server-side SHA-256 of (chat, message, materials), so replaying the
 * exact same request cannot create a second Work. We allow one replay after a
 * transport failure, never after a definite 4xx rejection.
 */
export function shouldReplayHandoff(
  outcome: "network" | "http",
  status: number | undefined,
  attempts: number
): boolean {
  if (attempts >= 1) return false;
  return outcome === "network" || (outcome === "http" && status !== undefined && status >= 500);
}

/** Error codes that mean the request was definitely refused; never replay. */
export const HANDOFF_TERMINAL_ERRORS = new Set([
  "WORK_CHAT_SOURCE_NOT_FOUND",
  "WORK_CHAT_SOURCE_UNSUPPORTED",
  "WORK_CHAT_MATERIAL_CONFLICT",
  "WORK_CHAT_MATERIAL_LIMIT",
  "PROJECT_INACTIVE"
]);

export function isTerminalHandoffError(code: string | undefined): boolean {
  return !!code && HANDOFF_TERMINAL_ERRORS.has(code);
}
