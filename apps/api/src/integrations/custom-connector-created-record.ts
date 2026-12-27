import type { CustomConnectorDraft } from "./custom-connector-store.js";

// Deliberately narrow REST convention. A service cannot supply its own URL,
// choose between multiple readers, or override a provider-specific identity.
export function createdRecordRead(draft: CustomConnectorDraft, operationId: string) {
  const host = new URL(draft.base_url).hostname;
  if (host === "api.github.com" || host === "gitlab.com") return;
  const write = draft.operations.find((op) => op.id === operationId);
  if (
    write?.method !== "POST" ||
    !write.body ||
    write.parameters.length ||
    !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/u.test(write.path)
  )
    return;
  const pattern = write.path + "/{id}";
  const parts = pattern.split("/");
  const reads = draft.operations.filter((op) => {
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
    read.path !== pattern ||
    read.body ||
    read.parameters.length !== 1 ||
    param?.name !== "id" ||
    param.location !== "path" ||
    !param.required ||
    (param.type !== "integer" && param.type !== "string")
  )
    return;
  return { id: read.id, numeric: param.type === "integer", parameter: "id" as const };
}

export function recordId(raw: unknown) {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return raw;
  if (typeof raw === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u.test(raw)) return raw;
}

export function createdRecordId(status: number, body: unknown, numeric: boolean, request: string) {
  if (status !== 201 || !body || typeof body !== "object" || Array.isArray(body) || !("id" in body))
    return;
  const id = recordId(body.id);
  const sent = JSON.parse(request) as Record<string, unknown>;
  if ((numeric && typeof id !== "number") || (Object.hasOwn(sent, "id") && sent.id !== id)) return;
  return id;
}

export function sameRecord(status: number, body: unknown, id: string | number) {
  return (
    status === 200 &&
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    "id" in body &&
    body.id === id
  );
}
