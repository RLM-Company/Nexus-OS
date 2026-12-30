export type ReadyFile = {
  feed_id: string;
  file_id: string;
  size_bytes: number;
  sha256: string;
  state: string;
};
export async function verifiedOrder(response: Response, source: string, file: ReadyFile) {
  const header = (name: string) => response.headers.get(name);
  if (
    !response.ok ||
    response.status !== 200 ||
    response.redirected ||
    file.state !== "ready" ||
    !Number.isSafeInteger(file.size_bytes) ||
    file.size_bytes < 1 ||
    file.size_bytes > 262144 ||
    header("x-kosmora-source") !== encodeURIComponent(source) ||
    header("x-kosmora-feed-id") !== file.feed_id ||
    header("x-kosmora-sha256") !== file.sha256 ||
    header("content-type")?.split(";")[0] !== "application/json" ||
    !response.body
  ) {
    await response.body?.cancel();
    throw Error("ORDER_DOWNLOAD");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(file.size_bytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) throw Error("ORDER_DOWNLOAD");
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  if (offset !== bytes.length || !globalThis.crypto?.subtle) throw Error("ORDER_DOWNLOAD");
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (x) =>
    x.toString(16).padStart(2, "0")
  ).join("");
  if (sha !== file.sha256) throw Error("ORDER_DOWNLOAD");
  return new Blob([bytes], { type: "application/json" });
}
