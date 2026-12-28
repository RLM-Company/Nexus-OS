// A readback mapping is data, never a URL, a script or a JSONPath expression.
// Both the preview editor and the server apply the same bounded grammar.
export type RecordMapping = { parameter: string; created_id: string; read_id: string };

export function recordFieldName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/u.test(name) &&
    !/^(?:__proto__|prototype|constructor|_method|host)$/iu.test(name) &&
    !/(?:secret|token|password|passwd|authorization|cookie|api[-_]?key|bearer|private[-_]?key|credential|signature|session|webhook|url|uri|nonce|[A-Za-z0-9]{32,})/iu.test(
      name
    )
  );
}

export function recordIdPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 128) return false;
  const segments = value.split(".");
  return (
    segments.length <= 4 &&
    segments.every(recordFieldName) &&
    /^(?:id|ID|uuid|UUID|identifier|[A-Za-z][A-Za-z0-9_-]*(?:Id|ID|Uuid|UUID|_id|-id|_uuid|-uuid))$/u.test(
      segments.at(-1)!
    )
  );
}

export function recordMapping(value: unknown): RecordMapping | undefined {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 3 ||
    !["parameter", "created_id", "read_id"].every((key) => Object.hasOwn(value, key))
  )
    return;
  const { parameter, created_id, read_id } = value as Record<string, unknown>;
  if (!recordFieldName(parameter) || !recordIdPath(created_id) || !recordIdPath(read_id)) return;
  return { parameter, created_id, read_id };
}
