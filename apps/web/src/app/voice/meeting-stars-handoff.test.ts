import { beforeEach, describe, expect, it } from "vitest";
import { meetingStarsDraftKey, readMeetingStarsDraft } from "./meeting-stars-handoff";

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
Object.defineProperty(globalThis, "sessionStorage", { value: storage, configurable: true });

describe("Stars handoff from a meeting", () => {
  beforeEach(() => storage.clear());

  it("returns a bounded, one-shot draft written by the meeting", () => {
    const draft = {
      meetingId: "meeting-" + "a".repeat(64),
      projectId: "project-1",
      taskIndex: 2
    };
    storage.setItem(meetingStarsDraftKey, JSON.stringify(draft));
    expect(readMeetingStarsDraft()).toEqual(draft);
    expect(storage.getItem(meetingStarsDraftKey)).toBeNull();
  });

  it("refuses a malformed or foreign-shaped draft without throwing", () => {
    const bad = [
      "not json",
      JSON.stringify({ meetingId: "meeting-short", projectId: "p", taskIndex: 0 }),
      JSON.stringify({ meetingId: "meeting-" + "a".repeat(64), projectId: "", taskIndex: 0 }),
      JSON.stringify({ meetingId: "meeting-" + "a".repeat(64), projectId: "p", taskIndex: -1 })
    ];
    for (const value of bad) {
      storage.setItem(meetingStarsDraftKey, value);
      expect(readMeetingStarsDraft()).toBeNull();
      storage.setItem(meetingStarsDraftKey, value);
    }
  });
});
