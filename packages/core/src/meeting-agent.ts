/** Meeting agent: roles, split permissions, transcript and minutes.
 * Permissions are granted per participant per capability and revoked
 * immediately — a revoked capability cannot be used even by an in-flight turn.
 * A synthetic adapter proves the interface; it is never presented as a real
 * meeting with people. */
import { createHash } from "node:crypto";

export type MeetingCapability = "listen" | "write" | "transcribe" | "speak" | "create_task";
export type MeetingPurpose = "transcription" | "minutes" | "follow_up";
export type MeetingParticipant = {
  id: string;
  role: "host" | "agent" | "human";
  capabilities: MeetingCapability[];
};
export type MeetingTurn = {
  participant_id: string;
  capability: MeetingCapability;
  text: string;
  at: string;
  recording?: { job_id: string; sha256: string };
};
export type MeetingTask = {
  from: string;
  text: string;
  at: string;
};
export type MeetingMinutesEntry = {
  at: string;
  kind: "decision" | "question" | "task" | "note";
  text: string;
};
export type Meeting = {
  id: string;
  title: string;
  purpose?: MeetingPurpose;
  participants: MeetingParticipant[];
  transcript: MeetingTurn[];
  tasks: MeetingTask[];
  minutes: MeetingMinutesEntry[];
  status: "active" | "ended";
};
export class MeetingError extends Error {
  constructor(
    readonly code:
      "CAPABILITY_REVOKED" | "UNKNOWN_PARTICIPANT" | "MEETING_ENDED" | "INVALID_MEETING"
  ) {
    super(code);
  }
}
export type MeetingEvent =
  | { type: "speak"; participant_id: string; text: string; at: string }
  | { type: "write"; participant_id: string; text: string; at: string }
  | { type: "transcribe"; participant_id: string; text: string; at: string }
  | { type: "grant"; participant_id: string; capability: MeetingCapability }
  | { type: "revoke"; participant_id: string; capability: MeetingCapability }
  | { type: "task"; participant_id: string; text: string; at: string }
  | { type: "decision"; text: string; at: string }
  | { type: "question"; text: string; at: string }
  | { type: "end"; at: string };

export function createMeeting(input: {
  id: string;
  title: string;
  purpose?: MeetingPurpose;
  participants: MeetingParticipant[];
}): Meeting {
  const ids = new Set(input.participants.map((participant) => participant.id));
  if (!input.id || !input.title || ids.size !== input.participants.length)
    throw new MeetingError("INVALID_MEETING");
  return {
    id: input.id,
    title: input.title,
    ...(input.purpose === undefined ? {} : { purpose: input.purpose }),
    participants: input.participants.map((participant) => ({
      ...participant,
      capabilities: [...participant.capabilities]
    })),
    transcript: [],
    tasks: [],
    minutes: [],
    status: "active"
  };
}

const can = (meeting: Meeting, participantId: string, capability: MeetingCapability): void => {
  const participant = meeting.participants.find((entry) => entry.id === participantId);
  if (!participant) throw new MeetingError("UNKNOWN_PARTICIPANT");
  if (!participant.capabilities.includes(capability)) throw new MeetingError("CAPABILITY_REVOKED");
};

/** One pure transition. A capability is checked at the exact moment of use,
 * so a grant/revoke in the same batch changes behaviour immediately. */
export function applyMeetingEvent(meeting: Meeting, event: MeetingEvent): Meeting {
  if (meeting.status === "ended") throw new MeetingError("MEETING_ENDED");
  if (event.type === "grant") {
    // A grant only requires the participant to exist; capabilities are additive.
    const participant = meeting.participants.find((entry) => entry.id === event.participant_id);
    if (!participant) throw new MeetingError("UNKNOWN_PARTICIPANT");
    return {
      ...meeting,
      participants: meeting.participants.map((participant) =>
        participant.id === event.participant_id &&
        !participant.capabilities.includes(event.capability)
          ? { ...participant, capabilities: [...participant.capabilities, event.capability] }
          : participant
      )
    };
  }
  if (event.type === "revoke") {
    // A trusted participant may revoke mid-meeting, but the target must exist.
    // Silently accepting a revoke for an unknown id would hide a typo or a
    // stale client and make an actually-active capability look removed.
    const participant = meeting.participants.find((entry) => entry.id === event.participant_id);
    if (!participant) throw new MeetingError("UNKNOWN_PARTICIPANT");
    if (!participant.capabilities.includes(event.capability)) return meeting;
    return {
      ...meeting,
      participants: meeting.participants.map((entry) =>
        entry.id === event.participant_id
          ? {
              ...entry,
              capabilities: entry.capabilities.filter((cap) => cap !== event.capability)
            }
          : entry
      )
    };
  }
  if (event.type === "task") {
    can(meeting, event.participant_id, "create_task");
    // Idempotent by (author, task text): a repeated deliver/reconnect event
    // must not create a second assignment. The same text from a different
    // author is a different instruction and is kept.
    if (
      meeting.tasks.some((task) => task.from === event.participant_id && task.text === event.text)
    )
      return meeting;
    return {
      ...meeting,
      tasks: [...meeting.tasks, { from: event.participant_id, text: event.text, at: event.at }],
      minutes: [
        ...meeting.minutes,
        { at: event.at, kind: "task", text: `${event.participant_id}: ${event.text}` }
      ]
    };
  }
  if (event.type === "decision" || event.type === "question") {
    if (
      event.type === "question" &&
      meeting.transcript.filter(({ at }) => at === event.at).length !== 1
    )
      throw new MeetingError("INVALID_MEETING");
    return {
      ...meeting,
      minutes: [...meeting.minutes, { at: event.at, kind: event.type, text: event.text }]
    };
  }
  if (event.type === "end") {
    return { ...meeting, status: "ended" };
  }
  can(meeting, event.participant_id, event.type);
  return {
    ...meeting,
    transcript: [
      ...meeting.transcript,
      {
        participant_id: event.participant_id,
        capability: event.type,
        text: event.text,
        at: event.at
      }
    ]
  };
}

export type MeetingMinutes = {
  format: "kosmora.meeting-minutes.v1";
  meeting_id: string;
  title: string;
  purpose?: MeetingPurpose;
  participants: Array<{ id: string; role: string; capabilities: MeetingCapability[] }>;
  decisions: MeetingMinutesEntry[];
  questions: MeetingMinutesEntry[];
  tasks: MeetingTask[];
  digest: string;
};

/** Minutes with timecodes, decisions and tasks; digest over the exact content. */
export function meetingMinutes(meeting: Meeting): MeetingMinutes {
  return {
    format: "kosmora.meeting-minutes.v1",
    meeting_id: meeting.id,
    title: meeting.title,
    ...(meeting.purpose === undefined ? {} : { purpose: meeting.purpose }),
    participants: meeting.participants.map((participant) => ({
      id: participant.id,
      role: participant.role,
      capabilities: [...participant.capabilities]
    })),
    decisions: meeting.minutes.filter((entry) => entry.kind === "decision"),
    questions: meeting.minutes.filter((entry) => entry.kind === "question"),
    tasks: meeting.tasks,
    digest: createHash("sha256")
      .update(
        JSON.stringify({
          id: meeting.id,
          ...(meeting.purpose === undefined ? {} : { purpose: meeting.purpose }),
          transcript: meeting.transcript,
          minutes: meeting.minutes,
          tasks: meeting.tasks
        })
      )
      .digest("hex")
  };
}
