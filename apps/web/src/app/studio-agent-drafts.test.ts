import { beforeEach, describe, expect, it } from "vitest";
import {
  readStudioAgentDraft,
  writeStudioAgentDraft,
  studioDraftRoom
} from "./studio-agent-drafts";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  clear(): void {
    this.values.clear();
  }
}
const storage = new MemoryStorage();
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

describe("Studio agent draft survives a reload", () => {
  beforeEach(() => storage.clear());

  it("restores the draft for the same room key only", () => {
    writeStudioAgentDraft("profile:project:tool", "Сделай презентацию");
    expect(readStudioAgentDraft("profile:project:tool")).toBe("Сделай презентацию");
    expect(readStudioAgentDraft("profile:project:other")).toBe("");
  });

  it("isolates live workspace keys by owner, chat, project and skill on reload", () => {
    const args = ["a".repeat(64), "p".repeat(36), "c".repeat(36), "presentations"] as const;
    const key = studioDraftRoom(...args)!;
    expect(key).toBeTruthy();
    writeStudioAgentDraft(key, "Только мой черновик");
    expect(readStudioAgentDraft(key)).toBe("Только мой черновик");
    for (const other of [
      studioDraftRoom("b".repeat(64), args[1], args[2], args[3]),
      studioDraftRoom(args[0], null, args[2], args[3]),
      studioDraftRoom(args[0], args[1], null, args[3]),
      studioDraftRoom(args[0], args[1], args[2], "games")
    ]) {
      expect(other).toBeTruthy();
      expect(readStudioAgentDraft(other!)).toBe("");
    }
    expect(studioDraftRoom(null, null, null, "research")).toBeNull();
    expect(studioDraftRoom("local", "p:c", null, "sites")).toBeNull();
    expect(readStudioAgentDraft("constructor")).toBe("");
  });

  it("clears the stored draft when the composer is emptied", () => {
    writeStudioAgentDraft("room-1", "text");
    writeStudioAgentDraft("room-1", "");
    expect(readStudioAgentDraft("room-1")).toBe("");
  });

  it("ignores malformed, oversized and foreign-key records", () => {
    storage.setItem("kosmora:studio-agent-drafts:v1", "not json");
    expect(readStudioAgentDraft("room-1")).toBe("");
    storage.setItem(
      "kosmora:studio-agent-drafts:v1",
      JSON.stringify({ "room-1": "x".repeat(20_001), "../escape": "bad" })
    );
    expect(readStudioAgentDraft("room-1")).toBe("");
    expect(readStudioAgentDraft("../escape")).toBe("");
  });
});
