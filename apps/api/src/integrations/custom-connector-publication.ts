import { createHash } from "node:crypto";
import { CustomConnectorCatalog } from "./custom-connector-catalog.js";
import { exportCustomConnectorPackage } from "./custom-connector-package.js";
import type { CustomConnectorStore, CustomScope } from "./custom-connector-store.js";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const format = "kosmora.custom-catalog-submission.v1";
type Entry = { id: string; version: number; title: string; summary: string; package_json: string };
type SubmissionBody = { format: string; entry: Entry; published: false };
const snapshot = (entries: Entry[]) =>
  JSON.stringify({ format: "kosmora.custom-catalog.v1", entries });

function exact(value: unknown, keys: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    throw Error("CUSTOM_PUBLICATION_INVALID");
  return value as Record<string, unknown>;
}

function validateEntry(value: unknown) {
  const row = exact(value, ["id", "version", "title", "summary", "package_json"]);
  const entry = {
    id: row.id,
    version: row.version,
    title: row.title,
    summary: row.summary,
    package_json: row.package_json
  } as Entry;
  const raw = snapshot([entry]);
  // Use the canonical catalog validator, including the lossless package recompile.
  new CustomConnectorCatalog(raw, sha(raw));
  return entry;
}

export function prepareCatalogSubmission(
  store: CustomConnectorStore,
  scope: CustomScope,
  connector: string,
  input: {
    revision: number;
    draft_sha256: string;
    id: string;
    version: number;
    title: string;
    summary: string;
    public_description_confirmed: boolean;
  }
) {
  if (input.public_description_confirmed !== true)
    throw Error("CUSTOM_PUBLICATION_CONSENT_REQUIRED");
  const saved = store.read(scope, connector);
  if (
    saved.state !== "draft" ||
    saved.revision !== input.revision ||
    saved.draft.draft_sha256 !== input.draft_sha256
  )
    throw Error("CUSTOM_REVISION_CONFLICT");
  const entry = validateEntry({
    id: input.id,
    version: input.version,
    title: input.title,
    summary: input.summary,
    package_json: JSON.stringify(exportCustomConnectorPackage(saved.draft))
  });
  const body: SubmissionBody = { format, entry, published: false };
  return { ...body, submission_sha256: sha(JSON.stringify(body)) };
}

export function reviewCatalogSubmission(raw: string) {
  if (Buffer.byteLength(raw) > 800_000) throw Error("CUSTOM_PUBLICATION_INVALID");
  const value = exact(JSON.parse(raw) as unknown, [
    "format",
    "entry",
    "published",
    "submission_sha256"
  ]);
  if (
    value.format !== format ||
    value.published !== false ||
    typeof value.submission_sha256 !== "string"
  )
    throw Error("CUSTOM_PUBLICATION_INVALID");
  const body: SubmissionBody = { format, entry: validateEntry(value.entry), published: false };
  if (sha(JSON.stringify(body)) !== value.submission_sha256)
    throw Error("CUSTOM_PUBLICATION_DIGEST_MISMATCH");
  return { ...body, submission_sha256: value.submission_sha256 };
}

/** Offline moderator operation. The caller independently reviews the exact
 * submission and pins the current catalog. This produces a new snapshot,
 * never changes an active service, and makes no claim about author identity. */
export function assembleCatalogPublication(input: {
  current: string;
  current_sha256: string;
  submission: string;
  reviewed_submission_sha256: string;
  expected_entry_version: number;
}) {
  new CustomConnectorCatalog(input.current, input.current_sha256);
  const reviewed = reviewCatalogSubmission(input.submission);
  if (reviewed.submission_sha256 !== input.reviewed_submission_sha256)
    throw Error("CUSTOM_PUBLICATION_DIGEST_MISMATCH");
  const current = JSON.parse(input.current) as { entries: Entry[] };
  const existing = current.entries.find((entry) => entry.id === reviewed.entry.id);
  if (
    !Number.isSafeInteger(input.expected_entry_version) ||
    input.expected_entry_version < 0 ||
    (existing?.version ?? 0) !== input.expected_entry_version ||
    reviewed.entry.version !== input.expected_entry_version + 1
  )
    throw Error("CUSTOM_PUBLICATION_VERSION_CONFLICT");
  const entries = current.entries.filter((entry) => entry.id !== reviewed.entry.id);
  entries.push(reviewed.entry);
  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const manifest = snapshot(entries);
  const digest = sha(manifest);
  new CustomConnectorCatalog(manifest, digest);
  return { manifest, catalog_sha256: digest, publication_authorized: false, deployed: false };
}
