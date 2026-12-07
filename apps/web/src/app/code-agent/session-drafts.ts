export type LocalCodeDraft = {
  identity: string;
  reviewHash: string | null;
  edits: Array<{ path: string; before: string | null; content: string; selected: boolean }>;
  diff: string | null;
  filesDirty: boolean;
};

const KEY = "kosmora-code-session-drafts:v1";
const MAX_EDIT_BYTES = 160_000;
const MAX_DRAFTS = 24;
const SAFE_PATH = /^[A-Za-z0-9._/@+=,-]{1,240}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function validDraft(value: unknown): value is LocalCodeDraft {
  if (!isRecord(value)) return false;
  if (
    typeof value.identity !== "string" ||
    value.identity.length < 1 ||
    value.identity.length > 400 ||
    (value.reviewHash !== null &&
      (typeof value.reviewHash !== "string" || value.reviewHash.length > 200)) ||
    typeof value.filesDirty !== "boolean" ||
    (value.diff !== null && (typeof value.diff !== "string" || value.diff.length > MAX_EDIT_BYTES))
  )
    return false;
  if (!Array.isArray(value.edits) || value.edits.length > 8) return false;
  let bytes = 0;
  for (const item of value.edits) {
    if (!isRecord(item)) return false;
    if (
      typeof item.path !== "string" ||
      !SAFE_PATH.test(item.path) ||
      item.path.split("/").some((part) => part === ".." || part === "." || part === "") ||
      typeof item.content !== "string" ||
      (item.before !== null && typeof item.before !== "string") ||
      typeof item.selected !== "boolean"
    )
      return false;
    bytes += item.content.length;
    if (bytes > MAX_EDIT_BYTES) return false;
  }
  return true;
}

/** Read all persisted drafts defensively: one bad entry never blocks the rest. */
export function readSessionDrafts(storage?: Pick<Storage, "getItem">): Map<string, LocalCodeDraft> {
  const result = new Map<string, LocalCodeDraft>();
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(KEY);
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return result;
    const entries = parsed.entries;
    if (!Array.isArray(entries) || entries.length > MAX_DRAFTS) return result;
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.key !== "string" || entry.key.length > 400) continue;
      if (validDraft(entry.draft)) result.set(entry.key, entry.draft);
    }
  } catch {
    /* Corrupt or unavailable client storage must not break the editor. */
  }
  return result;
}

/** Persist a bounded snapshot. Never throws: an editor draft is helpful, not required. */
export function writeSessionDrafts(
  drafts: Map<string, LocalCodeDraft>,
  storage?: Pick<Storage, "setItem" | "removeItem">
): void {
  try {
    const target = storage ?? globalThis.localStorage;
    const entries = [...drafts.entries()]
      .slice(0, MAX_DRAFTS)
      .map(([key, draft]) => ({ key, draft }));
    if (!entries.length) {
      target.removeItem(KEY);
      return;
    }
    target.setItem(KEY, JSON.stringify({ version: 1, entries }));
  } catch {
    /* Quota-exceeded or disabled storage: in-memory drafts remain active. */
  }
}
