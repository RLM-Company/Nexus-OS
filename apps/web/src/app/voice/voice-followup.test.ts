import { briefReplies, recognitionLanguage, preferredBrowserVoice } from "./voice-settings";
import { beforeEach, afterEach, vi, expect, it } from "vitest";
import {
  workQuestion,
  workAnswer,
  collectWatches,
  dismissNotice,
  monitorQueue
} from "./voice-followup";
import { voiceReceiptPrefix, saveWatch, followupKey } from "./voice-work";

const requestId = "aaaa0000-0000-0000-0000-000000000001",
  workId = "bbbb0000-0000-0000-0000-000000000002";
const key = voiceReceiptPrefix("a") + "project";
const result = {
  project_id: "project",
  id: workId,
  request: { client_request_id: requestId },
  version: 1,
  status: "completed"
};
const mock = vi.fn();
const signal = new AbortController().signal;
beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    get length() {
      return data.size;
    },
    key: (n: number) => [...data.keys()][n],
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v)
  });
  sessionStorage.setItem(key, JSON.stringify({ requestId, workId }));
  vi.stubGlobal("fetch", mock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  mock.mockReset();
});
it("only monitors the owner, dismisses once, never sends task data", async () => {
  const emit = vi.fn();
  expect(collectWatches("b")).toEqual([]);
  const q = monitorQueue(collectWatches("a"), emit);
  mock.mockResolvedValueOnce(Response.json({ ...result, goal: "private" }));
  await q.read(signal);
  await q.read(signal);
  expect(mock).toHaveBeenCalledOnce();
  expect(mock.mock.calls[0]?.[1]).not.toHaveProperty("body");
  expect(mock.mock.calls[0]?.[1]).not.toHaveProperty("method");
  expect(emit).toHaveBeenCalledOnce();
  expect(JSON.stringify(emit.mock.calls)).not.toContain("private");
  const notice = emit.mock.calls[0]![0] as Parameters<typeof dismissNotice>[0];
  dismissNotice(notice);
  expect(collectWatches("a")).toEqual([]);
  sessionStorage.setItem(key, JSON.stringify({ requestId: workId }));
  expect(collectWatches("a")).toHaveLength(1);
});
it.each([401, 403, 404])("stops on access loss %i", async (status) => {
  const emit = vi.fn(),
    q = monitorQueue(collectWatches("a"), emit);
  mock.mockResolvedValueOnce(new Response(null, { status }));
  await q.read(signal);
  expect(q.pending()).toBe(0);
  expect(emit).not.toHaveBeenCalled();
});
it.each([
  { project_id: "other" },
  { id: requestId },
  { request: { client_request_id: workId } },
  { status: "unknown" }
])("ignores unrelated or invalid results %j", async (change) => {
  const emit = vi.fn(),
    q = monitorQueue(collectWatches("a"), emit);
  mock.mockResolvedValueOnce(Response.json({ ...result, ...change }));
  await q.read(signal);
  expect(emit).not.toHaveBeenCalled();
});
it("backs off, recovers lost launch receipt and follows new status after dismissal", async () => {
  sessionStorage.setItem(key, JSON.stringify({ requestId }));
  const emit = vi.fn(),
    q = monitorQueue(collectWatches("a"), emit);
  const pending = { ...result, status: "awaiting_approval" };
  mock
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(Response.json({ items: [pending] }))
    .mockResolvedValueOnce(Response.json({ items: [pending] }))
    .mockResolvedValueOnce(Response.json({ items: [result] }));
  await q.read(signal);
  expect(q.delay()).toBeGreaterThan(5000);
  await q.read(signal);
  expect(q.delay()).toBe(5000);
  dismissNotice(emit.mock.calls[0]![0] as Parameters<typeof dismissNotice>[0]);
  await q.read(signal);
  expect(emit).toHaveBeenCalledOnce();
  await q.read(signal);
  expect(emit).toHaveBeenCalledTimes(2);
});
it("discards superseded receipts even if an old request finishes late", async () => {
  const emit = vi.fn(),
    q = monitorQueue(collectWatches("a"), emit);
  mock.mockResolvedValueOnce(Response.json(result));
  const inflight = q.read(signal);
  sessionStorage.setItem(key, JSON.stringify({ requestId: workId }));
  await inflight;
  expect(emit).not.toHaveBeenCalled();
});

it("clears stale approval on resume and revocation", async () => {
  const clear = vi.fn(),
    emit = vi.fn(),
    q = monitorQueue(collectWatches("a"), emit, clear);
  for (const status of ["paused", "running", "awaiting_approval"]) {
    mock.mockResolvedValueOnce(Response.json({ ...result, status }));
    await q.read(signal);
  }
  mock.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await q.read(signal);
  expect(emit).toHaveBeenCalledTimes(2);
  expect(clear).toHaveBeenCalledTimes(2);
  expect(clear).toHaveBeenCalledWith(key);
  expect(q.pending()).toBe(0);
});

it("reads a current plan and progress without running anything", async () => {
  expect(workQuestion("Какой статус задачи?")).toBe("status");
  expect(workQuestion("Озвучь план поручения")).toBe("plan");
  expect(workQuestion("Составь план задачи")).toBeNull();
  const data = {
    ...result,
    status: "running",
    stage: "review",
    plan: { summary: "Сверить источники", instructions: "скрыто", requires_external_actions: true }
  };
  mock.mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json(data));
  const answer = await workAnswer("plan", "project", { requestId, workId }, signal);
  expect(answer).toContain("Сверить источники");
  expect(answer).not.toContain("скрыто");
  expect(await workAnswer("status", "project", { requestId, workId }, signal)).toContain(
    "Проверяю"
  );
  for (const call of mock.mock.calls) expect(call[1]).not.toHaveProperty("body");
});
it("does not read another project's plan", async () => {
  mock.mockResolvedValueOnce(Response.json(result));
  await expect(workAnswer("plan", "another", { requestId, workId }, signal)).rejects.toThrow(
    "NO_MATCH"
  );
});

it("restores accepted IDs after tab close without saving the goal or a hash", async () => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() {
      return data.size;
    },
    key: (n: number) => [...data.keys()][n],
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k)
  });
  const receipt = { requestId, workId, goalHash: "a".repeat(64) };
  saveWatch("a", key, receipt);
  expect(data.size).toBe(0);
  localStorage.setItem(followupKey("a"), "1");
  saveWatch("a", key, receipt);
  expect(JSON.parse(data.get(key + ":" + requestId)!)).toEqual({ requestId, workId });
  expect(collectWatches("a")).toHaveLength(1);
  sessionStorage.setItem(key, "");
  const items = collectWatches("a");
  expect(items[0]?.durable).toBe(true);
  expect(collectWatches("b")).toHaveLength(0);
  mock.mockResolvedValueOnce(Response.json(result));
  await monitorQueue(items, dismissNotice).read(signal);
  expect(collectWatches("a")).toHaveLength(0);
  expect(data.size).toBe(1);
});

it("keeps one user's assistant voice, language and short playback out of another account", () => {
  const settings = new Map([
    ["kosmora:voice-uri.v1:a", "one"],
    ["kosmora:voice-brief.v1:a", "1"],
    ["kosmora:voice-language.v1:a", "en-US"]
  ]);
  vi.stubGlobal("localStorage", { getItem: (k: string) => settings.get(k) ?? null });
  vi.stubGlobal("window", { speechSynthesis: { getVoices: () => [{ voiceURI: "one" }] } });
  expect(preferredBrowserVoice("a")?.voiceURI).toBe("one");
  expect(preferredBrowserVoice("b")).toBeUndefined();
  expect(briefReplies("a")).toBe(true);
  expect(briefReplies("b")).toBe(false);
  expect(recognitionLanguage("a")).toBe("en-US");
  expect(recognitionLanguage("b")).toBe("ru-RU");
});
