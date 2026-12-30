import { afterEach, expect, it, vi } from "vitest";
import {
  documentAttempt,
  DocumentUnconfirmed,
  DocumentConflict,
  listDocuments,
  openDocument,
  reconcileDocument,
  saveDocument
} from "./chat-tab-documents";
const signal = new AbortController().signal;
const project = "p";
const prev = {
  project_id: project,
  id: "doc",
  version: 2,
  format: "markdown" as const,
  title: "work.md",
  created_at: "",
  updated_at: ""
};
const content = "# Мой план";
const data = (id: string, version: number) => ({
  artifact: { ...prev, id, version },
  revision: {
    artifact_id: id,
    title: prev.title,
    format: prev.format,
    version,
    content,
    source: { kind: "manual" }
  }
});
function setup() {
  const mock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", mock);
  return mock;
}
afterEach(() => vi.unstubAllGlobals());

it.each([true, false])(
  "recovers a lost write once through a matching read (new %s)",
  async (fresh) => {
    const attempt = documentAttempt(project, prev.title, content, fresh ? undefined : prev);
    const full = data(attempt.id, attempt.baseVersion + 1);
    const mock = setup()
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce(Response.json(full));
    expect(await saveDocument(attempt, signal)).toEqual(full);
    expect(mock.mock.calls.map(([url, options]) => [url, options?.method ?? "GET"])).toEqual([
      ["/api/v1/projects/p/canvas" + (fresh ? "" : "/doc"), fresh ? "POST" : "PUT"],
      ["/api/v1/projects/p/canvas/" + attempt.id, "GET"]
    ]);
    const body = mock.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw Error("missing JSON payload");
    expect(JSON.parse(body)).toEqual({
      title: prev.title,
      format: prev.format,
      content,
      ...(fresh ? { client_request_id: attempt.id } : { baseVersion: 2 })
    });
  }
);
it("keeps the original attempt available if the network was down during reconciliation", async () => {
  const attempt = documentAttempt(project, prev.title, content);
  const mock = setup().mockRejectedValue(Error("offline"));
  await expect(saveDocument(attempt, signal)).rejects.toBeInstanceOf(DocumentUnconfirmed);
  mock.mockResolvedValueOnce(Response.json(data(attempt.id, 1)));
  expect((await reconcileDocument(attempt, signal))?.artifact.id).toBe(attempt.id);
  expect(mock.mock.calls.filter(([, opt]) => opt?.method === "POST")).toHaveLength(1);
});
it("never silently adopts a conflicting write", async () => {
  const attempt = documentAttempt(project, prev.title, content, prev);
  const mock = setup().mockResolvedValueOnce(
    Response.json({ error: { code: "CANVAS_VERSION_CONFLICT" } }, { status: 409 })
  );
  await expect(saveDocument(attempt, signal)).rejects.toBeInstanceOf(DocumentConflict);
  expect(mock).toHaveBeenCalledTimes(1);
  const changed = data("doc", 3);
  changed.revision.content = "Другой текст";
  mock.mockResolvedValueOnce(Response.json(changed));
  await expect(reconcileDocument(attempt, signal)).rejects.toBeInstanceOf(DocumentConflict);
});
it("rejects foreign, inconsistent or structured documents before rendering", async () => {
  const doc = data("doc", 1);
  const mock = setup();
  for (const wrong of [
    { ...doc, artifact: { ...doc.artifact, project_id: "other" } },
    { ...doc, revision: { ...doc.revision, source: { kind: "data_workspace" } } },
    { ...doc, revision: { ...doc.revision, version: 2 } },
    data("other", 1)
  ]) {
    mock.mockResolvedValueOnce(Response.json(wrong));
    await expect(openDocument(project, "doc", signal)).rejects.toThrow();
  }
  expect(() => documentAttempt("other", prev.title, content, prev)).toThrow();
  expect(() => documentAttempt(project, prev.title, "🚀".repeat(131073))).toThrow();
});
it("fetches both pages and de-duplicates a doc shifted between reads", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...prev, id: "doc" + i }));
  const mock = setup()
    .mockResolvedValueOnce(Response.json({ items: rows.slice(0, 100) }))
    .mockResolvedValueOnce(Response.json({ items: rows.slice(99) }));
  expect(await listDocuments(project, signal)).toEqual(rows);
  expect(mock.mock.calls[1]?.[0]).toContain("offset=100");
});
it("does not read back a request after leaving the project", async () => {
  const ctrl = new AbortController();
  const mock = setup().mockImplementationOnce(() => {
    ctrl.abort();
    return Promise.reject(Error("navigation"));
  });
  await expect(
    saveDocument(documentAttempt(project, prev.title, content, prev), ctrl.signal)
  ).rejects.toThrow();
  expect(mock).toHaveBeenCalledTimes(1);
});
