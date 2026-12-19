import { afterEach, expect, it, vi } from "vitest";
import { verifyVoiceFiles } from "./verified-work";
const signal = new AbortController().signal;
const files = [
  { name: "note.md", content: "Два источника\n" },
  { name: "data.csv", content: "001,100" }
];
const headers = {
  "content-type": "text/plain; charset=utf-8",
  "content-disposition": "attachment; filename=note.md"
};
const verify = () => verifyVoiceFiles("project", "work", files, signal);
afterEach(() => vi.unstubAllGlobals());
it("only reads matching bytes from every download", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(files[0]!.content, { headers }))
    .mockResolvedValueOnce(new Response(files[1]!.content, { headers }));
  vi.stubGlobal("fetch", fetch);
  expect(await verify()).toContain("Два источника");
  expect(fetch).toHaveBeenLastCalledWith(
    "/api/v1/projects/project/work/work/files/data.csv",
    expect.objectContaining({ signal, redirect: "error", cache: "no-store" })
  );
});
it.each([
  ["001,10", 200],
  ["001,101", 200],
  ["001,1000", 200],
  ["001,100", 206],
  ["нет", 403],
  ["", 404]
] as const)("blocks missing, changed and truncated data %s %i", async (text, status) => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(files[0]!.content, { headers }))
    .mockResolvedValueOnce(new Response(text, { headers, status }));
  vi.stubGlobal("fetch", fetch);
  await expect(verify()).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("rejects a login page", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response("login", { headers: { "content-type": "text/html" } }))
  );
  await expect(verify()).rejects.toThrow("NOT_DOWNLOAD");
});
it("rejects duplicate or out-of-scope filenames and respects cancellation before fetch", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const list of [[...files, ...files], [{ name: "../outside", content: "no" }], []])
    await expect(verifyVoiceFiles("p", "w", list, signal)).rejects.toThrow("INVALID_WORK");
  await expect(verifyVoiceFiles("p", "w", files, AbortSignal.abort())).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
