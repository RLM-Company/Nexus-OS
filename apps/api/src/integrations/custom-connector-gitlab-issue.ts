import { isDeepStrictEqual } from "node:util";
import type { CustomConnectorDraft } from "./custom-connector-store.js";
type RecordData = Record<string, unknown>;
const collection =
  /^https:\/\/gitlab\.com\/api\/v4\/projects\/([1-9]\d*)\/issues(?:\/([1-9]\d*))?$/u;
const positive = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const fields = [
  "title",
  "description",
  "labels",
  "add_labels",
  "remove_labels",
  "assignee_ids",
  "state_event"
];

export function gitlabCreationRead(draft: CustomConnectorDraft, operationId: string) {
  if (
    !collection.test(draft.base_url + "/issues") ||
    !draft.operations.some(
      (o) => o.id === operationId && o.method === "POST" && o.path === "/issues"
    )
  )
    return;
  const reads = draft.operations.filter(
    (o) => o.method === "GET" && /^\/issues\/\{[^/]+\}$/u.test(o.path)
  );
  const op = reads[0],
    p = op?.parameters[0];
  if (
    reads.length !== 1 ||
    !op ||
    op.path !== "/issues/{issue_iid}" ||
    op.body ||
    op.parameters.length !== 1 ||
    !p ||
    p.name !== "issue_iid" ||
    p.location !== "path" ||
    !["integer", "string"].includes(p.type)
  )
    return;
  return { id: op.id, numeric: p.type === "integer", parameter: "issue_iid" as const };
}

// The global id and the project-local iid are different identifiers.
export function checkedGitlabIid(url: string, status: number, body: unknown) {
  const match = collection.exec(url);
  if (!match || !body || typeof body !== "object" || Array.isArray(body)) return;
  const row = body as RecordData;
  if (
    !positive(row.project_id) ||
    String(row.project_id) !== match[1] ||
    !positive(row.iid) ||
    !positive(row.id) ||
    (match[2] ? status !== 200 || String(row.iid) !== match[2] : status !== 201) ||
    ("issue_type" in row && row.issue_type !== "issue") ||
    "merge_status" in row ||
    "source_branch" in row
  )
    return;
  return row.iid;
}

function result(key: string, wanted: unknown, row: RecordData) {
  const name =
    key === "assignee_ids"
      ? "assignees"
      : key === "state_event"
        ? "state"
        : key === "add_labels" || key === "remove_labels"
          ? "labels"
          : key;
  if (!Object.hasOwn(row, name)) return "missing";
  const value = row[name];
  if (name === "state") {
    return (
      (wanted === "close" && value === "closed") || (wanted === "reopen" && value === "opened")
    );
  }
  if (name === "assignees") {
    if (!Array.isArray(wanted) || !Array.isArray(value)) return false;
    const assigned = value.map((user: unknown) =>
      user && typeof user === "object" && "id" in user ? user.id : null
    );
    if (!assigned.every(positive)) return false;
    if (wanted.length === 1 && wanted[0] === 0) return !assigned.length;
    return wanted.every(positive) && isDeepStrictEqual([...wanted].sort(), assigned.sort());
  }
  if (name === "labels") {
    if (
      typeof wanted !== "string" ||
      !Array.isArray(value) ||
      !value.every((v) => typeof v === "string")
    )
      return false;
    const list = wanted === "" ? [] : wanted.split(",").map((label) => label.trim());
    if (list.some((label) => !label)) return false;
    if (key === "labels") return isDeepStrictEqual(list.sort(), [...value].sort());
    return (
      list.length > 0 && list.every((label) => value.includes(label) === (key === "add_labels"))
    );
  }
  return isDeepStrictEqual(value, wanted);
}

export function compareGitlabIssue(
  url: string,
  expected: RecordData,
  status: number,
  actual: RecordData
) {
  if (
    !/^https:\/\/gitlab\.com\/api\/v4\/projects\/[^/]+\/issues(?:\/[^/?#]*)?\/?(?:[?#].*)?$/iu.test(
      url
    )
  )
    return;
  const keys = Object.keys(expected);
  if (!keys.length || !checkedGitlabIid(url, status, actual))
    return { state: "unavailable" as const };
  const missing: string[] = [],
    different: string[] = [];
  for (const key of keys) {
    const verdict = result(key, expected[key], actual);
    if (verdict === "missing") missing.push(key);
    else if (!verdict) different.push(key);
  }
  const mismatches = missing.length + different.length;
  const state = !mismatches
    ? ("matching" as const)
    : missing.length === keys.length
      ? ("unavailable" as const)
      : mismatches < keys.length
        ? ("partial" as const)
        : ("different" as const);
  return { state, missing, different };
}

export function gitlabMismatchFields(url: string, keys: string[] | undefined) {
  return collection.test(url) ? keys?.filter((key) => fields.includes(key)) : undefined;
}
