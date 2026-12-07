import { describe, expect, it } from "vitest";
import { applyVoiceAgentEvent, createVoiceAgent, VoiceAgentError } from "./voice-agent-core";
import { recognizeVoiceIntent } from "./voice-intents-core";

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

  it("blocks input on link loss, resumes only safe states and drops late callbacks", () => {
    let state = applyVoiceAgentEvent(createVoiceAgent(), { type: "mic_granted" });
    state = applyVoiceAgentEvent(state, { type: "speech_started" });
    const before = state.turn;
    state = applyVoiceAgentEvent(state, { type: "link_lost", reason: "SERVER_UNREACHABLE" });
    expect(state.state).toBe("link_lost");
    expect(state.mic_error).toBe("SERVER_UNREACHABLE");
    expect(state.turn).toBe(before + 1);
    expect(state.link_lost_from).toBe("listening");
    // A late transcript from the broken link cannot move the machine forward.
    expect(() =>
      applyVoiceAgentEvent(state, { type: "speech_ended", transcript: "поставь задачу" })
    ).toThrow(VoiceAgentError);
    expect(() => applyVoiceAgentEvent(state, { type: "speech_started" })).toThrow(VoiceAgentError);

    // Reconnect restores a safe state, clears the error and keeps the turn.
    state = applyVoiceAgentEvent(state, { type: "link_restored" });
    expect(state).toMatchObject({ state: "idle", mic_error: null, link_lost_from: null });
    expect(state.turn).toBe(before + 1);
    state = applyVoiceAgentEvent(state, { type: "speech_started" });
    expect(state.state).toBe("listening");
  });

  it("does not auto-resume unfinished work after reconnect", () => {
    let state = applyVoiceAgentEvent(createVoiceAgent(), { type: "mic_granted" });
    state = applyVoiceAgentEvent(state, { type: "speech_started" });
    state = applyVoiceAgentEvent(state, {
      type: "speech_ended",
      transcript: "поставь задачу сверить доставку"
    });
    state = applyVoiceAgentEvent(state, { type: "task_started" });
    expect(state.state).toBe("executing");
    const turnBeforeLoss = state.turn;
    state = applyVoiceAgentEvent(state, { type: "link_lost", reason: "DEVICE_DISCONNECTED" });
    expect(state.link_lost_from).toBe("executing");
    state = applyVoiceAgentEvent(state, { type: "link_restored" });
    // Still link_lost: reconnect is not a continuation permission for a paid task.
    expect(state.state).toBe("link_lost");
    expect(state.mic_error).toBeNull();
    state = applyVoiceAgentEvent(state, { type: "stop" });
    expect(state.state).toBe("link_lost");
    state = applyVoiceAgentEvent(state, { type: "link_reconciled" });
    expect(state.state).toBe("idle");
    expect(state.turn).toBeGreaterThan(turnBeforeLoss + 1);
  });
});

describe("local voice intents", () => {
  it("recognizes navigation, dictation, chat search and stops without a model", () => {
    expect(recognizeVoiceIntent("открой настройки")).toMatchObject({
      matched: true,
      intent: { kind: "navigate", requires_confirmation: false }
    });
    expect(recognizeVoiceIntent("открой неизвестный раздел")).toMatchObject({
      matched: true,
      intent: { kind: "clarify", requires_confirmation: false }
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
