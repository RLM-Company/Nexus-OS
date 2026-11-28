/**
 * Mapping of a Web Worker stack line back to the game.js source line.
 *
 * `gameWorkerSource(code)` wraps `code` in a fixed preamble. The first line of
 * the generated worker source is empty (the raw template starts with '\n'), so
 * the user's line 1 lands at worker line PREAMBLE_LINES + 1. We compute the
 * offset from the runtime itself rather than hard-coding it, and refuse to
 * guess when the code was not found at the expected position.
 */
export type GameDiagnostic = {
  source: "game.js";
  line: number | null;
  message: string;
  /** Short hash of the exact game.js bytes that produced the error. */
  sourceVersion: string;
};

/** Stable, bounded version label for the source that produced a diagnostic. */
export function gameSourceVersion(gameSource: string): string {
  let hash = 2166136261;
  for (let i = 0; i < gameSource.length; i += 1) {
    hash ^= gameSource.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const STACK_LINE = /(?:blob:[^\s)]+|https?:\/\/[^\s)]+):(\d+):(\d+)/;

export function mapWorkerErrorToGameLine(
  workerSource: string,
  gameSource: string,
  stack: string
): number | null {
  const at = workerSource.indexOf(gameSource);
  if (at < 0 || gameSource.length === 0) return null;
  const preambleLines = workerSource.slice(0, at).split("\n").length - 1;
  const match = STACK_LINE.exec(stack);
  if (!match) return null;
  const workerLine = Number(match[1]);
  if (!Number.isInteger(workerLine)) return null;
  const line = workerLine - preambleLines;
  const count = gameSource.split("\n").length;
  return line >= 1 && line <= count ? line : null;
}

/** Bounded, lossless extraction of the first error line from a worker stack. */
export function gameErrorMessage(stack: string): string {
  const first = stack.split("\n", 1)[0]?.trim() ?? "";
  return first.slice(0, 300) || "Ошибка в game.js";
}

/**
 * Hash of the game.js bytes that a saved project currently holds. Works for
 * both the v1 file list and the v2 single-object format; returns null for
 * anything that is not a complete game project.
 */
export function gameSourceVersionFromProject(source: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const project = value as { format?: unknown; files?: unknown };
  let gameJs: string | null = null;
  if (project.format === "kosmora.game-project.v1" && Array.isArray(project.files)) {
    const entry = (project.files as Array<Record<string, unknown>>).find(
      (item) =>
        item &&
        typeof item === "object" &&
        (item as { name?: unknown }).name === "game.js" &&
        typeof (item as { content?: unknown }).content === "string"
    );
    if (entry) gameJs = (entry as { content: string }).content;
  } else if (project.format === "kosmora.game-project.v2") {
    const files = project.files as { game_js?: unknown } | undefined;
    if (typeof files?.game_js === "string") gameJs = files.game_js;
  }
  return gameJs === null ? null : gameSourceVersion(gameJs);
}

export type GameDiagnosticState = {
  /** File that produced the error. Only game.js executes, so only it can fail. */
  file: "game.js";
  line: number | null;
  message: string;
  sourceVersion: string;
  /** True when the project's game.js has changed since the error was produced. */
  stale: boolean;
};

/**
 * Bind a runtime diagnostic to the exact source version and decide whether the
 * editor's current game.js is a different (newer) version. A stale diagnostic
 * is never presented as the current version's error; a new run replaces it.
 */
export function bindGameDiagnostic(
  diagnostic: { line: number | null; message: string; sourceVersion: string },
  projectSource: string | null
): GameDiagnosticState {
  const current = projectSource ? gameSourceVersionFromProject(projectSource) : null;
  return {
    file: "game.js",
    line: diagnostic.line,
    message: diagnostic.message,
    sourceVersion: diagnostic.sourceVersion,
    stale: current !== null && current !== diagnostic.sourceVersion
  };
}
