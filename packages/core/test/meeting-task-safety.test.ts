import { describe, expect, it } from "vitest";
import {
  applyMeetingEvent,
  createMeeting,
  MeetingError,
  meetingMinutes,
  type MeetingParticipant
} from "../src/meeting-agent.js";

const participants: MeetingParticipant[] = [
  { id: "host", role: "host", capabilities: ["listen", "write", "create_task"] },
  { id: "agent-a", role: "agent", capabilities: ["listen", "speak", "create_task"] }
];
const at = "2026-12-08T12:00:00.000Z";
const meeting = () => createMeeting({ id: "m1", title: "План спринта", participants });

describe("meeting participant and task safety", () => {
  it("rejects revoke for an unknown participant", () => {
    expect(() =>
      applyMeetingEvent(meeting(), { type: "revoke", participant_id: "ghost", capability: "speak" })
    ).toThrow(MeetingError);
    expect(() =>
      applyMeetingEvent(meeting(), { type: "revoke", participant_id: "ghost", capability: "speak" })
    ).toThrow("UNKNOWN_PARTICIPANT");
  });

  it("applies a real mid-meeting revoke exactly once", () => {
    const once = applyMeetingEvent(meeting(), {
      type: "revoke",
      participant_id: "agent-a",
      capability: "create_task"
    });
    expect(once.participants.find((p) => p.id === "agent-a")?.capabilities).not.toContain(
      "create_task"
    );
    expect(() =>
      applyMeetingEvent(once, { type: "task", participant_id: "agent-a", text: "do it", at })
    ).toThrow("CAPABILITY_REVOKED");
    // A repeated revoke of an already-absent capability is a no-op, not a new state.
    expect(
      applyMeetingEvent(once, {
        type: "revoke",
        participant_id: "agent-a",
        capability: "create_task"
      })
    ).toEqual(once);
  });

  it("does not duplicate a follow-up task after a reconnect/replay", () => {
    const withTask = applyMeetingEvent(meeting(), {
      type: "task",
      participant_id: "agent-a",
      text: "подготовить отчёт",
      at
    });
    const replay = applyMeetingEvent(withTask, {
      type: "task",
      participant_id: "agent-a",
      text: "подготовить отчёт",
      at: "2026-12-08T12:05:00.000Z"
    });
    expect(replay.tasks).toHaveLength(1);
    expect(replay.minutes.filter((entry) => entry.kind === "task")).toHaveLength(1);
    // Same request from another author remains a distinct instruction.
    const other = applyMeetingEvent(replay, {
      type: "task",
      participant_id: "host",
      text: "подготовить отчёт",
      at
    });
    expect(other.tasks).toHaveLength(2);
  });

  it("keeps the minutes digest stable for a replayed task", () => {
    const event = { type: "task" as const, participant_id: "agent-a" as const, text: "x", at };
    const once = applyMeetingEvent(meeting(), event);
    const replay = applyMeetingEvent(once, event);
    expect(meetingMinutes(replay).digest).toBe(meetingMinutes(once).digest);
  });
});
