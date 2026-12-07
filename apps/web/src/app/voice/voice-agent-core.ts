/** Voice agent state machine and local intents — pure and deterministic.
 *
 * The model is never invoked per audio frame: frames only feed cheap local
 * checks (VAD boundary decisions in the adapter layer), and the machine moves
 * through explicit states. Unknown utterances are clarified or explicitly
 * handed off to a work mode — never silently dispatched as a paid request.
 */

export type VoiceAgentState =
  | "idle"
  | "listening"
  | "processing"
  | "executing"
  | "speaking"
  | "mic_denied"
  | "mic_error"
  /** A transport/reconnect gap. Voice input and TTS are blocked until it is
   * explicitly restored; a late callback from the broken link is dropped. */
  | "link_lost";

export type VoiceAgentEvent =
  | { type: "mic_granted" }
  | { type: "mic_denied" }
  | { type: "mic_error"; code: string }
  | { type: "speech_started" }
  | { type: "speech_ended"; transcript: string }
  | { type: "intent_resolved"; intent: VoiceIntent }
  | { type: "unknown_utterance" }
  /** A local intent finished handling without a model or work-mode dispatch. */
  | { type: "local_handled" }
  | { type: "task_started" }
  | { type: "task_finished" }
  | { type: "speak_started" }
  | { type: "speak_finished" }
  /** Server/device link dropped. Do not send, dictate, speak or replay;
   * increment the turn so callbacks from the broken link are provably stale. */
  | { type: "link_lost"; reason: string }
  /** Explicit continuation after reconnect. Only idle/listening can resume
   * automatically; an unfinished task needs its own terminal/owner decision. */
  | { type: "link_restored" }
  /** Authenticated observation plus an explicit decision to discard the old
   * voice turn. Never replays an action or resumes remote work. */
  | { type: "link_reconciled" }
  | { type: "stop" };

export type VoiceAgentSnapshot = {
  state: VoiceAgentState;
  /** The last user transcript that produced the active processing/executing turn. */
  transcript: string;
  /** Set when the microphone is unusable; cleared by mic_granted. */
  mic_error: string | null;
  /** State interrupted by a link loss; only a safe state may auto-resume. */
  link_lost_from: VoiceAgentState | null;
  /** Turn counter: every stop/link loss increments it, so a late callback is dropped. */
  turn: number;
};

export type VoiceIntentKind =
  | "navigate"
  | "dictate"
  | "find_chat"
  | "speak_reply"
  | "stop_speaking"
  | "stop_task"
  | "pause_task"
  | "resume_task"
  | "create_task"
  | "clarify";

export type VoiceIntent = {
  kind: VoiceIntentKind;
  /** Validated payload for the intent; consumers re-check permissions. */
  payload: Record<string, string>;
  /** Raw utterance is kept for provenance, never sent anywhere by itself. */
  utterance: string;
  /** True when the intent needs the owner's explicit confirmation. */
  requires_confirmation: boolean;
};

export class VoiceAgentError extends Error {
  constructor(
    readonly code: "INVALID_TRANSITION" | "MIC_UNAVAILABLE" | "INTENT_REJECTED" | "TURN_MISMATCH"
  ) {
    super(code);
  }
}

export function createVoiceAgent(): VoiceAgentSnapshot {
  return { state: "idle", transcript: "", mic_error: null, link_lost_from: null, turn: 0 };
}

const MIC_STATES: VoiceAgentState[] = ["idle", "listening", "mic_denied", "mic_error"];
const RECOVERABLE_LINK_STATES: VoiceAgentState[] = ["idle", "listening", "processing", "speaking"];

/** One pure transition per event. A `stop` always increments the turn so any
 * late TTS/task callback from the previous turn is provably dropped. */
export function applyVoiceAgentEvent(
  state: VoiceAgentSnapshot,
  event: VoiceAgentEvent
): VoiceAgentSnapshot {
  const turn = event.type === "stop" || event.type === "link_lost" ? state.turn + 1 : state.turn;
  switch (event.type) {
    case "mic_granted": {
      if (!MIC_STATES.includes(state.state)) throw new VoiceAgentError("INVALID_TRANSITION");
      return { ...state, state: "idle", mic_error: null, link_lost_from: null, turn };
    }
    case "mic_denied":
      return { ...state, state: "mic_denied", mic_error: "MIC_PERMISSION_DENIED", turn };
    case "mic_error":
      return { ...state, state: "mic_error", mic_error: event.code, turn };
    case "speech_started": {
      if (
        state.state === "mic_denied" ||
        state.state === "mic_error" ||
        state.state === "link_lost"
      )
        throw new VoiceAgentError("MIC_UNAVAILABLE");
      if (state.state !== "idle" && state.state !== "listening")
        throw new VoiceAgentError("INVALID_TRANSITION");
      return { ...state, state: "listening", turn };
    }
    case "speech_ended": {
      if (state.state !== "listening") throw new VoiceAgentError("INVALID_TRANSITION");
      const text = event.transcript.trim();
      if (!text) return { ...state, state: "idle", turn };
      return { ...state, state: "processing", transcript: text, turn };
    }
    case "intent_resolved": {
      if (state.state !== "processing") throw new VoiceAgentError("INVALID_TRANSITION");
      return { ...state, turn };
    }
    case "unknown_utterance": {
      if (state.state !== "processing") throw new VoiceAgentError("INVALID_TRANSITION");
      return { ...state, state: "idle", turn };
    }
    case "local_handled": {
      if (state.state !== "processing") return state;
      return { ...state, state: "idle", turn };
    }
    case "task_started": {
      if (state.state !== "processing" && state.state !== "executing")
        throw new VoiceAgentError("INVALID_TRANSITION");
      return { ...state, state: "executing", turn };
    }
    case "task_finished": {
      if (state.state !== "executing") throw new VoiceAgentError("INVALID_TRANSITION");
      return { ...state, state: "idle", turn };
    }
    case "speak_started": {
      if (state.state !== "idle" && state.state !== "executing")
        throw new VoiceAgentError("INVALID_TRANSITION");
      return { ...state, state: "speaking", turn };
    }
    case "speak_finished": {
      if (state.state !== "speaking") return state;
      return { ...state, state: "idle", turn };
    }
    case "link_lost": {
      if (state.state === "link_lost") return state;
      return {
        ...state,
        state: "link_lost",
        // Keep the transcript for provenance only; no new action may use it.
        mic_error: event.reason,
        link_lost_from: state.state,
        turn
      };
    }
    case "link_restored": {
      if (state.state !== "link_lost") return state;
      // Unfinished work must end through its own terminal event or an explicit
      // owner decision; reconnect alone is never a continuation permission.
      const from = state.link_lost_from;
      if (!from || !RECOVERABLE_LINK_STATES.includes(from))
        return { ...state, mic_error: null, link_lost_from: null };
      return { ...state, state: "idle", mic_error: null, link_lost_from: null, turn };
    }
    case "link_reconciled":
      return state.state === "link_lost"
        ? { ...state, state: "idle", mic_error: null, link_lost_from: null, turn }
        : state;
    case "stop":
      return {
        ...state,
        // Stopping local audio cannot prove server/device availability.
        // Keep the link fence until an authenticated observation succeeds.
        state: state.state === "link_lost" ? "link_lost" : "idle",
        link_lost_from: state.state === "link_lost" ? state.link_lost_from : null,
        turn: state.turn + 1
      };
  }
}
