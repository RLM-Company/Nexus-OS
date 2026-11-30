import { describe, expect, it } from "vitest";
import {
  applyMeetingEvent,
  createMeeting,
  LocalRecordingMeetingAdapter,
  meetingMinutes,
  MeetingError
} from "../src/index.js";

describe("meeting agent permissions and minutes", () => {
  const at = "2026-11-28T12:00:00.000Z";
  const meeting = () =>
    createMeeting({
      id: "meet-1",
      title: "Сверка поставщиков",
      participants: [
        {
          id: "host",
          role: "host",
          capabilities: ["listen", "write", "transcribe", "speak", "create_task"]
        },
        { id: "agent", role: "agent", capabilities: ["listen", "transcribe"] },
        { id: "human-1", role: "human", capabilities: ["listen", "write", "create_task"] }
      ]
    });

  it("separates speaking permission and revokes it immediately", () => {
    let state = meeting();
    // The agent starts without "speak": a direct attempt is refused.
    expect(() =>
      applyMeetingEvent(state, {
        type: "speak",
        participant_id: "agent",
        text: "Напомню срок",
        at
      })
    ).toThrow("CAPABILITY_REVOKED");
    state = applyMeetingEvent(state, {
      type: "grant",
      participant_id: "agent",
      capability: "speak"
    });
    state = applyMeetingEvent(state, {
      type: "speak",
      participant_id: "agent",
      text: "Напомню срок",
      at
    });
    expect(state.transcript).toHaveLength(1);
    state = applyMeetingEvent(state, {
      type: "revoke",
      participant_id: "agent",
      capability: "speak"
    });
    expect(() =>
      applyMeetingEvent(state, { type: "speak", participant_id: "agent", text: "ещё", at })
    ).toThrow(MeetingError);
    // Revoked inside the same batch: the next event sees it immediately.
    const revoked = applyMeetingEvent(state, {
      type: "revoke",
      participant_id: "human-1",
      capability: "create_task"
    });
    expect(() =>
      applyMeetingEvent(revoked, { type: "task", participant_id: "human-1", text: "задача", at })
    ).toThrow("CAPABILITY_REVOKED");
  });

  it("builds minutes with timecodes, decisions and tasks", () => {
    let state = meeting();
    state = applyMeetingEvent(state, {
      type: "transcribe",
      participant_id: "agent",
      text: "Срок — 5 дней",
      at
    });
    state = applyMeetingEvent(state, { type: "decision", text: "Поставщик А выбран", at });
    state = applyMeetingEvent(state, {
      type: "task",
      participant_id: "host",
      text: "Проверить доставку",
      at
    });
    const ended = applyMeetingEvent(state, { type: "end", at });
    expect(ended.status).toBe("ended");
    expect(() =>
      applyMeetingEvent(ended, { type: "speak", participant_id: "host", text: "поздно", at })
    ).toThrow("MEETING_ENDED");
    const minutes = meetingMinutes(ended);
    expect(minutes.format).toBe("kosmora.meeting-minutes.v1");
    expect(minutes.decisions).toHaveLength(1);
    expect(minutes.tasks).toHaveLength(1);
    expect(minutes.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("drives a synthetic local recording adapter through the same interface", async () => {
    const adapter = new LocalRecordingMeetingAdapter();
    expect(adapter.descriptor).toMatchObject({ kind: "synthetic", real: false });
    await adapter.start({ meeting_id: "meet-1", title: "Тестовая запись" });
    adapter.pushUtterance({
      participant_id: "host",
      capability: "speak",
      text: "Старт совещания",
      at
    });
    adapter.pushUtterance({
      participant_id: "agent",
      capability: "transcribe",
      text: "Срок — 5 дней",
      at
    });
    expect(adapter.transcript()).toHaveLength(2);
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
});
