import { describe, expect, it } from "vitest";
import {
  applyVoiceAgentEvent,
  createVoiceAgent,
  VoiceAgentError,
  recognizeVoiceIntent,
  createMeeting,
  applyMeetingEvent,
  meetingMinutes,
  MeetingError,
  LocalRecordingMeetingAdapter
} from "../src/index.js";

describe("voice agent state machine", () => {
  const fullTurn = () => {
    let state = createVoiceAgent();
    state = applyVoiceAgentEvent(state, { type: "mic_granted" });
    state = applyVoiceAgentEvent(state, { type: "speech_started" });
    state = applyVoiceAgentEvent(state, {
      type: "speech_ended",
      transcript: "поставь задачу сравнить поставщиков"
    });
    return state;
  };

  it("walks idle → listening → processing → executing → speaking → idle", () => {
    let state = fullTurn();
    expect(state.state).toBe("processing");
    state = applyVoiceAgentEvent(state, { type: "task_started" });
    expect(state.state).toBe("executing");
    state = applyVoiceAgentEvent(state, { type: "speak_started" });
    expect(state.state).toBe("speaking");
    state = applyVoiceAgentEvent(state, { type: "speak_finished" });
    expect(state.state).toBe("idle");
  });

  it("records a mic failure and recovers after an explicit grant", () => {
    let state = applyVoiceAgentEvent(createVoiceAgent(), { type: "mic_denied" });
    expect(state.state).toBe("mic_denied");
    expect(state.mic_error).toBe("MIC_PERMISSION_DENIED");
    expect(() => applyVoiceAgentEvent(state, { type: "speech_started" })).toThrow(VoiceAgentError);
    state = applyVoiceAgentEvent(state, { type: "mic_granted" });
    expect(state.state).toBe("idle");
    expect(state.mic_error).toBeNull();
    state = applyVoiceAgentEvent(state, { type: "mic_error", code: "DEVICE_LOST" });
    expect(state.state).toBe("mic_error");
    expect(state.mic_error).toBe("DEVICE_LOST");
  });

  it("drops late speak callbacks after an explicit stop via the turn counter", () => {
    let state = fullTurn();
    state = applyVoiceAgentEvent(state, { type: "task_started" });
    state = applyVoiceAgentEvent(state, { type: "speak_started" });
    const stopped = applyVoiceAgentEvent(state, { type: "stop" });
    expect(stopped.state).toBe("idle");
    expect(stopped.turn).toBe(state.turn + 1);
    // Late speak_finished from the cancelled turn leaves the machine unchanged.
    expect(applyVoiceAgentEvent(stopped, { type: "speak_finished" })).toBe(stopped);
  });
});

describe("local voice intents", () => {
  it("recognizes navigation, dictation, chat search and stops without a model", () => {
    expect(recognizeVoiceIntent("открой проект")).toMatchObject({
      matched: true,
      intent: { kind: "navigate", requires_confirmation: false }
    });
    expect(recognizeVoiceIntent("надиктуй сравнение поставщиков")).toMatchObject({
      matched: true,
      intent: { kind: "dictate", payload: { text: "сравнение поставщиков" } }
    });
    expect(recognizeVoiceIntent("найди чат бюджет 2027")).toMatchObject({
      matched: true,
      intent: { kind: "find_chat", payload: { query: "бюджет 2027" } }
    });
    expect(recognizeVoiceIntent("тихо")).toMatchObject({
      matched: true,
      intent: { kind: "stop_speaking" }
    });
    expect(recognizeVoiceIntent("останови задачу")).toMatchObject({
      matched: true,
      intent: { kind: "stop_task" }
    });
  });

  it("requires confirmation for a task and keeps unknown utterances local", () => {
    const task = recognizeVoiceIntent("поставь задачу сверить доставку по поставщикам");
    expect(task).toMatchObject({
      matched: true,
      intent: {
        kind: "create_task",
        requires_confirmation: true,
        payload: { task: "сверить доставку по поставщикам" }
      }
    });
    expect(recognizeVoiceIntent("какая погода на марсе")).toEqual({
      matched: false,
      reason: "unknown"
    });
    expect(recognizeVoiceIntent("   ")).toEqual({ matched: false, reason: "unknown" });
  });
});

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
