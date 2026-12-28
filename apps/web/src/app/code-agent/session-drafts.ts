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

type DraftRun = {
  id: string;
  project_id?: string;
  editor_scope?: string;
  repository?: string;
  base_sha: string;
  proposal_hash?: string;
  proposal_snapshot_digest?: string;
};

/** Project and run ids alone must never rehydrate another account's code. */
export function draftKey(project: string, run: DraftRun): string | null {
  if (
    !run.editor_scope ||
    !/^[a-f0-9]{64}$/u.test(run.editor_scope) ||
    !run.repository ||
    (run.project_id !== undefined && run.project_id !== project)
  )
    return null;
  return JSON.stringify([run.editor_scope, project, run.repository, run.id]);
}

export function editorIdentity(run: DraftRun): string {
  return JSON.stringify([
    run.id,
    run.base_sha,
    run.proposal_hash ?? null,
    run.proposal_snapshot_digest ?? null
  ]);
}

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
  if (!Array.isArray(value.edits) || !value.edits.length || value.edits.length > 8) return false;
  let bytes = 0;
  let hasOmittedFile = false;
  const paths = new Set<string>();
  for (const item of value.edits) {
    if (!isRecord(item)) return false;
    if (
      typeof item.path !== "string" ||
      paths.has(item.path) ||
      !SAFE_PATH.test(item.path) ||
      item.path.split("/").some((part) => part === ".." || part === "." || part === "") ||
      typeof item.content !== "string" ||
      (item.before !== null && typeof item.before !== "string") ||
      typeof item.selected !== "boolean"
    )
      return false;
    paths.add(item.path);
    if (!item.selected) hasOmittedFile = true;
    bytes += item.content.length;
    if (bytes > MAX_EDIT_BYTES || (item.before?.length ?? 0) > MAX_EDIT_BYTES) return false;
  }
  return value.filesDirty || value.diff !== null || hasOmittedFile;
}

/** Read all persisted drafts defensively: one bad entry never blocks the rest. */
export function readSessionDrafts(storage?: Pick<Storage, "getItem">): Map<string, LocalCodeDraft> {
  const result = new Map<string, LocalCodeDraft>();
  try {
    const raw = (storage ?? globalThis.sessionStorage).getItem(KEY);
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return result;
    const entries = parsed.entries;
    if (!Array.isArray(entries) || entries.length > MAX_DRAFTS) return result;
    for (const entry of entries) {
      if (!isRecord(entry) || typeof entry.key !== "string" || entry.key.length > 800) continue;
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
): boolean {
  try {
    const target = storage ?? globalThis.sessionStorage;
    const entries = [...drafts.entries()]
      .filter(([key, draft]) => key.length <= 800 && validDraft(draft))
      .slice(-MAX_DRAFTS)
      .map(([key, draft]) => ({ key, draft }));
    if (!entries.length) {
      target.removeItem(KEY);
      return drafts.size === 0;
    }
    target.setItem(KEY, JSON.stringify({ version: 1, entries }));
    return entries.length === drafts.size;
  } catch {
    return false;
  }
}
