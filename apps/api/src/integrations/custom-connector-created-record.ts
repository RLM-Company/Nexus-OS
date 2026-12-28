import { recordFieldName, recordIdPath, type RecordMapping } from "@cosmora/core/connector-records";
import type { CustomConnectorDraft } from "./custom-connector-store.js";

type Candidate = {
  id: string;
  method: string;
  path: string;
  parameters: ReadonlyArray<{ name: string; type: string; location: string; required: boolean }>;
  body: unknown;
  exact_auth: unknown;
};

// Deliberately narrow REST convention. A service cannot supply its own URL,
// choose between multiple readers, or override a provider-specific identity.
export function findRecordReader(base: string, operations: readonly Candidate[], write: Candidate) {
  const host = new URL(base).hostname;
  if (host === "api.github.com" || host === "gitlab.com") return;
  if (
    write.method !== "POST" ||
    !write.body ||
    !write.exact_auth ||
    write.parameters.length ||
    !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/u.test(write.path)
  )
    return;
  const parts = [...write.path.split("/"), ""];
  const reads = operations.filter((op) => {
    if (op.method !== "GET") return false;
    const segments = op.path.split("/");
    // A literal sibling (e.g. /orders/latest) or overlapping template can
    // resolve to a different operation. Never guess which route will win.
    return (
      segments.length === parts.length &&
      segments.every(
        (part, index) =>
          index === parts.length - 1 ||
          part.includes("{") ||
          part.toLowerCase() === parts[index]?.toLowerCase()
      )
    );
  });
  const read = reads[0];
  const param = read?.parameters[0];
  if (
    reads.length !== 1 ||
    !read ||
    !param ||
    !recordFieldName(param.name) ||
    !read.exact_auth ||
    // Readback reuses the write grant. The grant store requires identical credentials.
    JSON.stringify(read.exact_auth) !== JSON.stringify(write.exact_auth) ||
    read.path !== write.path + "/{" + param.name + "}" ||
    read.body ||
    read.parameters.length !== 1 ||
    param.location !== "path" ||
    !param.required ||
    (param.type !== "integer" && param.type !== "string")
  )
    return;
  return { id: read.id, numeric: param.type === "integer", parameter: param.name };
}

export function recordId(raw: unknown) {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
  if (typeof raw === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(raw)) return raw;
}

export function createdRecordRead(draft: CustomConnectorDraft, operationId: string) {
  const write = draft.operations.find((op) => op.id === operationId);
  if (!write) return;
  const reader = findRecordReader(draft.base_url, draft.operations, write);
  if (!reader) return;
  const mapping = write.record_readback;
  if (mapping) return mapping.parameter === reader.parameter ? { ...reader, mapping } : undefined;
  // Preserve old approvals. Aliases never become active just because a matching route exists.
  return reader.parameter === "id" ? { ...reader, mapping: undefined } : undefined;
}

type Fields = Record<string, unknown>;
function object(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function aliases(mapping: RecordMapping) {
  return new Set([
    "id",
    // A route variable such as {order} can name the envelope in order.id.
    // Only treat ID-shaped variables as additional ID fields.
    ...(recordIdPath(mapping.parameter) ? [mapping.parameter] : []),
    mapping.created_id.split(".").at(-1)!,
    mapping.read_id.split(".").at(-1)!
  ]);
}

// A provider may expose both shapes at once. Neither is allowed to contradict
// the identifier taken from the explicitly chosen path.
function declaredIdsAgree(value: Fields, mapping: RecordMapping, id: string | number) {
  for (const path of [mapping.created_id, mapping.read_id]) {
    let current: unknown = value;
    for (const part of path.split(".")) {
      if (!object(current) || !Object.hasOwn(current, part)) {
        current = undefined;
        break;
      }
      current = current[part];
    }
    if (current !== undefined && current !== id) return false;
  }
  return true;
}

// Only use own properties of the declared object, never arrays or sibling envelopes.
// An envelope with a conflicting root ID cannot identify a single resource.
function locate(body: unknown, path: string, mapping?: RecordMapping) {
  const parts = path.split(".");
  const leaf = parts.pop()!;
  const parents: Fields[] = [];
  let current = body;
  for (const name of parts) {
    if (!object(current) || !Object.hasOwn(current, name)) return;
    parents.push(current);
    current = current[name];
  }
  if (!object(current) || !Object.hasOwn(current, leaf)) return;
  const id = recordId(current[leaf]);
  if (id === undefined) return;
  if (mapping) {
    if (!object(body) || !declaredIdsAgree(body, mapping, id)) return;
    for (const obj of [...parents, current])
      for (const field of aliases(mapping))
        if (Object.hasOwn(obj, field) && obj[field] !== id) return;
  }
  return { id, fields: current };
}

export function createdRecordId(
  status: number,
  body: unknown,
  numeric: boolean,
  request: string,
  mapping?: RecordMapping
) {
  if (status !== 201) return;
  const found = locate(body, mapping?.created_id ?? "id", mapping);
  if (!found || (numeric && typeof found.id !== "number")) return;
  const sent = JSON.parse(request) as unknown;
  if (!object(sent)) return;
  for (const field of mapping ? aliases(mapping) : ["id"]) {
    if (Object.hasOwn(sent, field) && sent[field] !== found.id) return;
  }
  if (mapping && !declaredIdsAgree(sent, mapping, found.id)) return;
  return found.id;
}

export function recordFields(
  body: unknown,
  id: string | number,
  mapping?: RecordMapping,
  phase: "created" | "read" = "read"
) {
  const located = locate(
    body,
    phase === "created" ? (mapping?.created_id ?? "id") : (mapping?.read_id ?? "id"),
    mapping
  );
  return located?.id === id ? located.fields : undefined;
}

export function sameRecord(
  status: number,
  body: unknown,
  id: string | number,
  mapping?: RecordMapping
) {
  return status === 200 && recordFields(body, id, mapping) !== undefined;
}
