import { describe, expect, it } from "vitest";
import {
  draftKey,
  editorIdentity,
  readSessionDrafts,
  writeSessionDrafts,
  type LocalCodeDraft
} from "./session-drafts";

function memory(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key)
  };
}

const draft = (overrides: Partial<LocalCodeDraft> = {}): LocalCodeDraft => ({
  identity: "run-1:hash-1",
  reviewHash: "review-1",
  edits: [{ path: "src/value.js", before: "old", content: "new", selected: true }],
  diff: "--- a/src/value.js\n+++ b/src/value.js",
  filesDirty: true,
  ...overrides
});

describe("Koscode session drafts across reload", () => {
  it("survives a browser security error while acquiring sessionStorage itself", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      }
    });
    try {
      expect(readSessionDrafts().size).toBe(0);
      expect(writeSessionDrafts(new Map([["p:r", draft()]]))).toBe(false);
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "sessionStorage", descriptor);
      else Reflect.deleteProperty(globalThis, "sessionStorage");
    }
  });

  it("round-trips a bound draft", () => {
    const storage = memory();
    const drafts = new Map([["project-1:run-1", draft()]]);
    writeSessionDrafts(drafts, storage);
    const restored = readSessionDrafts(storage);
    expect(restored.get("project-1:run-1")).toEqual(draft());
  });

  it("skips malformed and oversized entries without breaking others", () => {
    const raw = JSON.stringify({
      version: 1,
      entries: [
        { key: "bad", draft: { identity: "x", edits: "not-an-array" } },
        { key: "project-1:run-2", draft: draft() },
        {
          key: "project-1:run-3",
          draft: draft({
            edits: [{ path: "../secret", before: null, content: "x", selected: true }]
          })
        }
      ]
    });
    const restored = readSessionDrafts(memory({ "kosmora-code-session-drafts:v1": raw }));
    expect([...restored.keys()]).toEqual(["project-1:run-2"]);
  });

  it("removes storage when the last draft is gone", () => {
    const storage = memory();
    writeSessionDrafts(new Map([["p:r", draft()]]), storage);
    expect(storage.getItem("kosmora-code-session-drafts:v1")).not.toBeNull();
    writeSessionDrafts(new Map(), storage);
    expect(storage.getItem("kosmora-code-session-drafts:v1")).toBeNull();
  });

  it("survives corrupt stored JSON", () => {
    const restored = readSessionDrafts(memory({ "kosmora-code-session-drafts:v1": "{broken" }));
    expect(restored.size).toBe(0);
  });

  it("binds drafts to the server scope and repository but detects snapshot changes separately", () => {
    const run = {
      id: "r",
      project_id: "p",
      repository: "org/repo",
      editor_scope: "a".repeat(64),
      base_sha: "1".repeat(40)
    };
    const key = draftKey("p", run);
    expect(key).toBeTruthy();
    expect(draftKey("p", { ...run, editor_scope: "" })).toBeNull();
    expect(draftKey("another", run)).toBeNull();
    for (const change of [
      { editor_scope: "b".repeat(64) },
      { repository: "org/else" },
      { id: "another" }
    ])
      expect(draftKey("p", { ...run, ...change })).not.toBe(key);
    for (const change of [
      { base_sha: "2".repeat(40) },
      { proposal_hash: "other" },
      { proposal_snapshot_digest: "changed" }
    ]) {
      const next = { ...run, ...change };
      expect(draftKey("p", next)).toBe(key);
      expect(editorIdentity(next)).not.toBe(editorIdentity(run));
    }
  });

  it("keeps the most recent 24 and rejects invalid paths, duplicates and overlarge content", () => {
    const storage = memory();
    const edits = draft().edits;
    const drafts = new Map(Array.from({ length: 25 }, (_, i) => [String(i), draft()] as const));
    drafts.set("duplicate", draft({ edits: [...edits, ...edits] }));
    drafts.set("oversized", draft({ diff: "a".repeat(160001) }));
    drafts.set("bad", draft({ edits: [{ ...edits[0]!, path: "../file" }] }));
    expect(writeSessionDrafts(drafts, storage)).toBe(false);
    expect([...readSessionDrafts(storage).keys()]).toEqual(
      Array.from({ length: 24 }, (_, i) => String(i + 1))
    );
  });
});
