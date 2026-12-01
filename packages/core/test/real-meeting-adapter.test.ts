import { describe, expect, it } from "vitest";
import {
  GenericPlatformMeetingAdapter,
  LocalRecordingMeetingAdapter,
  MeetingError,
  type MeetingAdapter
} from "../src/index.js";

describe("real meeting adapter", () => {
  const at = "2026-11-28T12:00:00.000Z";

  it("generic adapter without credentials reports synthetic", () => {
    const adapter = new GenericPlatformMeetingAdapter("Zoom");
    expect(adapter.descriptor.real).toBe(false);
    expect(adapter.descriptor.platform).toBe("Zoom");
    expect(adapter.descriptor.required_credentials.length).toBeGreaterThan(0);
  });

  it("generic adapter with credentials reports real", () => {
    const adapter = new GenericPlatformMeetingAdapter("Zoom", {
      apiKey: "key",
      endpoint: "https://zoom.example.com",
      meetingId: "meet-123"
    });
    expect(adapter.descriptor.real).toBe(true);
    expect(adapter.descriptor.required_credentials).toEqual([]);
  });

  it("generic adapter without credentials throws on start", async () => {
    const adapter = new GenericPlatformMeetingAdapter("Zoom");
    await expect(adapter.start({ meeting_id: "meet-1", title: "Test" })).rejects.toThrow(
      MeetingError
    );
  });

  it("generic adapter with credentials starts successfully", async () => {
    const adapter = new GenericPlatformMeetingAdapter("Zoom", {
      apiKey: "key",
      endpoint: "https://zoom.example.com",
      meetingId: "meet-123"
    });
    await adapter.start({ meeting_id: "meet-1", title: "Test" });
    adapter.stop();
  });

  it("generic adapter pushUtterance collects transcript", async () => {
    const adapter = new GenericPlatformMeetingAdapter("Zoom", {
      apiKey: "key",
      endpoint: "https://zoom.example.com",
      meetingId: "meet-123"
    });
    await adapter.start({ meeting_id: "meet-1", title: "Test" });
    adapter.pushUtterance({
      participant_id: "host",
      capability: "speak",
      text: "Привет",
      at
    });
    adapter.pushUtterance({
      participant_id: "agent",
      capability: "transcribe",
      text: "Слушаю",
      at
    });
    const transcript = adapter.transcript();
    expect(transcript).toHaveLength(2);
    expect(transcript[0]!.text).toBe("Привет");
    expect(transcript[1]!.text).toBe("Слушаю");
    adapter.stop();
    expect(() =>
      adapter.pushUtterance({
        participant_id: "host",
        capability: "speak",
        text: "после стопа",
        at
      })
    ).toThrow(MeetingError);
  });

  it("LocalRecordingMeetingAdapter remains synthetic", () => {
    const adapter = new LocalRecordingMeetingAdapter();
    expect(adapter.descriptor).toMatchObject({
      kind: "synthetic",
      real: false,
      platform: "local-recording"
    });
  });

  it("MeetingAdapter type is satisfied by GenericPlatformMeetingAdapter", () => {
    const adapter: MeetingAdapter = new GenericPlatformMeetingAdapter("Zoom", {
      apiKey: "key",
      endpoint: "https://zoom.example.com",
      meetingId: "meet-123"
    });
    expect(adapter.descriptor.real).toBe(true);
  });
});
