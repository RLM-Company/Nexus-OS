type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as ObjectValue) : undefined;
/** Keep the complete native response in its receipt. Give the model decoded mail,
 * not base64 and binary attachments. Missing or unsupported bodies stay explicit. */
export function serviceSourceForModel(
  service: string,
  operation: string,
  result: unknown
): unknown {
  if (service !== "gmail" || operation !== "read") return result;
  const envelope = object(result),
    message = object(envelope?.data),
    payload = object(message?.payload);
  const identity = {
    service,
    operation,
    observed_at: envelope?.observed_at,
    source_id: typeof message?.id === "string" ? message.id : undefined
  };
  const headers = (part: ObjectValue) =>
    Array.isArray(part.headers)
      ? part.headers.flatMap((value) => {
          const h = object(value);
          return typeof h?.name === "string" && typeof h.value === "string"
            ? [{ name: h.name.toLowerCase(), value: h.value }]
            : [];
        })
      : [];
  if (!payload)
    return {
      ...identity,
      content_status: "unavailable",
      reason: "The API returned no readable message payload. Do not claim to have read its body."
    };
  const metadata = headers(payload).filter((h) =>
    ["from", "to", "cc", "date", "subject", "message-id"].includes(h.name)
  );
  const parts: { mime_type: string; text: string }[] = [],
    attachments: { name: string; mime_type: string }[] = [];
  let visited = 0,
    bytes = 0,
    unavailable = false;
  const visit = (value: unknown, depth: number) => {
    const part = object(value);
    if (!part || depth > 12 || ++visited > 128) throw Error("unsupported");
    const mime = typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
    if (typeof part.filename === "string" && part.filename) {
      attachments.push({ name: part.filename, mime_type: mime });
      return;
    }
    if (Array.isArray(part.parts)) for (const child of part.parts) visit(child, depth + 1);
    if (mime !== "text/plain" && mime !== "text/html") return;
    const body = object(part.body),
      data = body?.data;
    if (typeof data !== "string" || !data) {
      if (body?.attachmentId || Number(body?.size) > 0) unavailable = true;
      return;
    }
    if (!/^[A-Za-z0-9_-]+={0,2}$/u.test(data)) throw Error("unsupported");
    const decoded = Buffer.from(data, "base64url");
    if (decoded.toString("base64url") !== data.replace(/=+$/u, "")) throw Error("unsupported");
    bytes += decoded.length;
    if (bytes > 32768) throw Error("too_large");
    const contentType = headers(part).find((h) => h.name === "content-type")?.value ?? "";
    const charset = /charset\s*=\s*["']?([a-zA-Z0-9_-]+)/iu.exec(contentType)?.[1] ?? "utf-8";
    let text: string;
    try {
      text = new TextDecoder(charset, { fatal: true }).decode(decoded);
    } catch {
      throw Error("unsupported");
    }
    parts.push({ mime_type: mime, text });
  };
  try {
    visit(payload, 0);
  } catch (error) {
    return {
      ...identity,
      headers: metadata,
      content_status: error instanceof Error ? error.message : "unsupported",
      reason:
        "Message body could not be supplied completely; no partial body is included. Attachments were not downloaded."
    };
  }
  const plain = parts.filter((part) => part.mime_type === "text/plain"),
    chosen = plain.length ? plain : parts;
  return {
    ...identity,
    headers: metadata,
    content_status: unavailable ? "partial" : chosen.length ? "available" : "unavailable",
    body_parts: chosen,
    attachments,
    attachments_downloaded: false,
    ...(!chosen.length ? { reason: "No decodable inline text body was returned." } : {})
  };
}
