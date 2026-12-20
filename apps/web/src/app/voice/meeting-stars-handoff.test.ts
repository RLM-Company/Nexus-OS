import { beforeEach, describe, expect, it } from "vitest";
import {
  meetingStarsDraftKey,
  readMeetingStarsDraft,
  writeMeetingStarsDraft
} from "./meeting-stars-handoff";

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

const session = new MemoryStorage();
const local = new MemoryStorage();
Object.defineProperty(globalThis, "sessionStorage", { value: session, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: local, configurable: true });

const draft = {
  meetingId: "meeting-" + "a".repeat(64),
  projectId: "project-1",
  taskIndex: 2
};

describe("Stars handoff from a meeting", () => {
  beforeEach(() => {
    session.clear();
    local.clear();
  });

  it("returns a bounded, one-shot draft and clears both storages", () => {
    expect(writeMeetingStarsDraft(draft)).toBe(true);
    expect(readMeetingStarsDraft()).toEqual(draft);
    expect(session.getItem(meetingStarsDraftKey)).toBeNull();
    expect(local.getItem(meetingStarsDraftKey)).toBeNull();
  });

  it("survives a reload when session storage is gone", () => {
    writeMeetingStarsDraft(draft);
    session.clear();
    expect(readMeetingStarsDraft()).toEqual(draft);
    expect(local.getItem(meetingStarsDraftKey)).toBeNull();
  });

  it("refuses a malformed or foreign-shaped draft without throwing", () => {
    const bad = [
      "not json",
      JSON.stringify({ meetingId: "meeting-short", projectId: "p", taskIndex: 0 }),
      JSON.stringify({ meetingId: "meeting-" + "a".repeat(64), projectId: "", taskIndex: 0 }),
      JSON.stringify({ meetingId: "meeting-" + "a".repeat(64), projectId: "p", taskIndex: -1 })
    ];
    for (const value of bad) {
      session.setItem(meetingStarsDraftKey, value);
      expect(readMeetingStarsDraft()).toBeNull();
      local.setItem(meetingStarsDraftKey, value);
      expect(readMeetingStarsDraft()).toBeNull();
    }
  });
});
