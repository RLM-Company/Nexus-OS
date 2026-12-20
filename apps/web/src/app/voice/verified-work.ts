import type { ManagerWorkFiles } from "@cosmora/contracts";

// Compare the actual download bytes, including line endings and any leading BOM.
// Never speak an error page or a partial response.
async function verifyDownload(url: string, content: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    redirect: "error",
    mode: "same-origin"
  });
  const expected = new TextEncoder().encode(content);
  const reader = response.body?.getReader();
  if (!reader) throw Error("NO_BODY");
  let offset = 0;
  try {
    if (
      response.status !== 200 ||
      !/^text\/plain(?:;|$)/i.test(response.headers.get("content-type") ?? "") ||
      !/^attachment;/i.test(response.headers.get("content-disposition") ?? "")
    )
      throw Error("NOT_DOWNLOAD");
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (
        offset + value.length > expected.length ||
        value.some((byte, i) => byte !== expected[offset + i])
      )
        throw Error("DIFFERENT_BYTES");
      offset += value.length;
    }
    if (offset !== expected.length) throw Error("TRUNCATED");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function verifyVoiceFiles(
  project: string,
  id: string,
  files: ManagerWorkFiles["files"],
  signal: AbortSignal
) {
  if (
    !project ||
    !id ||
    [project, id].some((s) => s === "." || s === "..") ||
    !files.length ||
    files.length > 8 ||
    new Set(files.map((f) => f.name)).size !== files.length ||
    files.some(
      (f) =>
        !f.content.trim() ||
        f.content.length > 64000 ||
        f.name.length > 100 ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]*\.(md|txt|json|html|css|js|ts|py|csv|forma)$/.test(f.name)
    )
  )
    throw Error("INVALID_WORK");
  const base =
    "/api/v1/projects/" +
    encodeURIComponent(project) +
    "/work/" +
    encodeURIComponent(id) +
    "/files/";
  for (const file of files) {
    signal.throwIfAborted();
    await verifyDownload(base + encodeURIComponent(file.name), file.content, signal);
  }
  signal.throwIfAborted();
  const doc = files.find((f) => /\.(md|txt)$/.test(f.name));
  return (
    "Содержимое файлов сверено с результатом Koswork. " +
    files.map((f) => f.name).join(", ") +
    (doc ? ". Начало файла " + doc.name + ". " + doc.content.slice(0, 1200) : ".")
  );
}
