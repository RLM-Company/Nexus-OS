import { describe, expect, it } from "vitest";
import { readSessionDrafts, writeSessionDrafts, type LocalCodeDraft } from "./session-drafts";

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
  it("survives a browser security error while acquiring localStorage itself", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      }
    });
    try {
      expect(readSessionDrafts().size).toBe(0);
      expect(() => writeSessionDrafts(new Map([["p:r", draft()]]))).not.toThrow();
    } finally {
      if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
      else Reflect.deleteProperty(globalThis, "localStorage");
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
});
