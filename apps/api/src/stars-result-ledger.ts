import { createHash } from "node:crypto";

/** Stars 10 result ledger - immutable, versioned result records with
 * verifiable producer/inputs/hashes, senior notes, addressable revisions,
 * separate human acceptance and deterministic recovery. This is a leaf module:
 * it never rewrites the root mission state, WorkDAG or artifact storage. */

export type ResultRecord = {
  id: string;
  version: number;
  producer: string;
  input_versions: readonly string[];
  artifact_ref: string;
  sha256: string;
  bytes: number;
  created_at: string;
  notes: ResultNote[];
  acceptance: AcceptanceEntry[];
};
export type ResultNote = {
  id: string;
  author: string;
  severity: "blocker" | "minor";
  text: string;
  at: string;
  addressed_by: string | null;
};
export type AcceptanceEntry = {
  actor: string;
  at: string;
  decision: "accepted" | "rejected";
  reason: string;
  version: number;
};
export type StarsResultLedger = {
  results: Record<string, ResultRecord[]>;
};

const digest = (content: string): string =>
  createHash("sha256").update(content, "utf8").digest("hex");
const latest = (ledger: StarsResultLedger, id: string): ResultRecord | undefined =>
  ledger.results[id]?.at(-1);

export const emptyLedger = (): StarsResultLedger => ({ results: {} });

/** Record a real produced artifact. The caller supplies the bytes read from
 * storage; this function never trusts a claimed "done" text. */
export function recordResult(input: {
  ledger: StarsResultLedger;
  id: string;
  producer: string;
  input_versions: readonly string[];
  artifact_ref: string;
  content: string;
  at: string;
}): ResultRecord {
  if (!input.id || !input.producer || !input.artifact_ref || input.input_versions.length === 0)
    throw Error("INVALID_RESULT_INPUT");
  const bytes = Buffer.byteLength(input.content, "utf8");
  if (!bytes) throw Error("EMPTY_RESULT");
  const previous = latest(input.ledger, input.id);
  const record: ResultRecord = {
    id: input.id,
    version: previous ? previous.version + 1 : 1,
    producer: input.producer,
    input_versions: [...input.input_versions],
    artifact_ref: input.artifact_ref,
    sha256: digest(input.content),
    bytes,
    created_at: input.at,
    notes: [],
    acceptance: []
  };
  input.ledger.results[input.id] = [...(input.ledger.results[input.id] ?? []), record];
  return record;
}

/** Senior review. Notes are addressable; a blocker cannot be skipped. */
export function reviewResult(input: {
  ledger: StarsResultLedger;
  id: string;
  version: number;
  author: string;
  notes: Array<{ id: string; severity: ResultNote["severity"]; text: string }>;
  at: string;
}): ResultRecord {
  const record = input.ledger.results[input.id]?.find((item) => item.version === input.version);
  if (!record) throw Error("RESULT_VERSION_NOT_FOUND");
  if (new Set(input.notes.map((note) => note.id)).size !== input.notes.length)
    throw Error("DUPLICATE_NOTE");
  if (record.notes.some((note) => note.severity === "blocker" && !note.addressed_by))
    throw Error("BLOCKER_NOT_ADDRESSED");
  for (const note of input.notes)
    record.notes.push({ ...note, author: input.author, at: input.at, addressed_by: null });
  return record;
}

/** Revision is created only after addressing the exact open note; previous
 * versions stay available and are never overwritten. */
export function reviseResult(input: {
  ledger: StarsResultLedger;
  id: string;
  addresses: string;
  producer: string;
  content: string;
  at: string;
}): ResultRecord {
  const current = latest(input.ledger, input.id);
  if (!current) throw Error("RESULT_NOT_FOUND");
  const note = current.notes.find((item) => item.id === input.addresses);
  if (!note || note.addressed_by) throw Error("NOTE_NOT_OPEN");
  note.addressed_by = `${input.producer}@${input.at}`;
  const next = recordResult({
    ledger: input.ledger,
    id: input.id,
    producer: input.producer,
    input_versions: [...current.input_versions, `${current.id}@v${current.version}`],
    artifact_ref: `${current.artifact_ref}#v${current.version + 1}`,
    content: input.content,
    at: input.at
  });
  return next;
}

/** Human acceptance is separate from model verification and append-only. */
export function acceptResult(input: {
  ledger: StarsResultLedger;
  id: string;
  version: number;
  actor: string;
  decision: AcceptanceEntry["decision"];
  reason: string;
  at: string;
}): ResultRecord {
  const record = input.ledger.results[input.id]?.find((item) => item.version === input.version);
  if (!record) throw Error("RESULT_VERSION_NOT_FOUND");
  if (record.notes.some((note) => note.severity === "blocker" && !note.addressed_by))
    throw Error("BLOCKER_NOT_ADDRESSED");
  record.acceptance.push({
    actor: input.actor,
    at: input.at,
    decision: input.decision,
    reason: input.reason,
    version: input.version
  });
  return record;
}

/** Compare two versions without mutating either. */
export function compareVersions(
  ledger: StarsResultLedger,
  id: string,
  from: number,
  to: number
): { from: ResultRecord; to: ResultRecord; bytesDelta: number; hashChanged: boolean } {
  const a = ledger.results[id]?.find((item) => item.version === from);
  const b = ledger.results[id]?.find((item) => item.version === to);
  if (!a || !b) throw Error("RESULT_VERSION_NOT_FOUND");
  return { from: a, to: b, bytesDelta: b.bytes - a.bytes, hashChanged: a.sha256 !== b.sha256 };
}

/** A manager restart resumes from the persisted ledger. The cursor identifies
 * exactly the version + open notes; no completed artifact is re-created. */
export function recoveryCursor(ledger: StarsResultLedger, id: string): string {
  const record = latest(ledger, id);
  if (!record) throw Error("RESULT_NOT_FOUND");
  const open = record.notes
    .filter((note) => !note.addressed_by)
    .map((note) => note.id)
    .sort();
  return digest(
    JSON.stringify({
      id,
      version: record.version,
      sha256: record.sha256,
      acceptance: record.acceptance.length,
      open
    })
  ).slice(0, 24);
}

/** Verify that content still matches the recorded digest before packaging. */
export function assertArtifact(record: ResultRecord, content: string): void {
  if (digest(content) !== record.sha256 || Buffer.byteLength(content, "utf8") !== record.bytes)
    throw Error("ARTIFACT_HASH_MISMATCH");
}

/** Best-effort structural inspection. Unsupported formats are reported, never
 * claimed as verified. */
export function inspectResult(
  name: string,
  content: string
): {
  kind: "json" | "csv" | "html" | "markdown" | "text" | "unsupported";
  opened: boolean;
  detail: string;
} {
  if (name.endsWith(".json")) {
    try {
      JSON.parse(content);
      return { kind: "json", opened: true, detail: "JSON.parse ok" };
    } catch {
      return { kind: "json", opened: false, detail: "JSON.parse failed" };
    }
  }
  if (name.endsWith(".csv")) {
    const lines = content.split(/\r?\n/u).filter(Boolean);
    const columns = lines[0]?.split(",").length ?? 0;
    return {
      kind: "csv",
      opened: lines.length > 0 && lines.every((line) => line.split(",").length === columns),
      detail: `${lines.length} rows, ${columns} columns`
    };
  }
  if (name.endsWith(".html")) {
    return {
      kind: "html",
      opened: /<html[\s>]/iu.test(content) && /<\/html>/iu.test(content),
      detail: "HTML document boundaries"
    };
  }
  if (name.endsWith(".md")) {
    return {
      kind: "markdown",
      opened: content.trim().length > 0,
      detail: `${content.split(/\r?\n/u).length} lines`
    };
  }
  return { kind: "unsupported", opened: false, detail: "no structural opener registered" };
}
