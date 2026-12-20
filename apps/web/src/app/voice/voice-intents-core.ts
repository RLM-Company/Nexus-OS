/** Local intent recognition for ordinary Kosmora voice commands.
 * Pure phrase matching: no model call per frame, no network, no hidden reading.
 * Commands outside the supported interface stay local. Other conversational
 * phrases may go to the current chat, subject to its normal send gate. */
import { stripAddress } from "./local-commands";
import type { VoiceIntent } from "./voice-agent-core";

type IntentRule = {
  kind: VoiceIntent["kind"];
  requires_confirmation: boolean;
  test: RegExp;
  payload: (match: RegExpMatchArray) => Record<string, string>;
};

const RULES: IntentRule[] = [
  {
    kind: "navigate",
    requires_confirmation: false,
    test: /^(?:открой|перейди (?:в|к)|покажи)\s+(?:раздел\s+)?(чат|работу|koswork|косворк|koscode|коскод|stars|старс|настройки|игры|сайты)[.!]?$/iu,
    payload: (match) => {
      const key = match[1]?.toLowerCase() ?? "";
      return {
        target:
          new Map([
            ["косворк", "koswork"],
            ["коскод", "koscode"],
            ["старс", "stars"]
          ]).get(key) ?? key
      };
    }
  },
  {
    kind: "navigate",
    requires_confirmation: false,
    test: /^(?:начни|открой|создай)\s+новый чат[.!]?$/iu,
    payload: () => ({ target: "new_chat" })
  },
  {
    kind: "dictate",
    requires_confirmation: false,
    test: /^(?:надиктуй|диктуй)\s+/iu,
    payload: (match) => ({
      text: (match.input ?? "").replace(/^(?:надиктуй|диктуй)\s+/iu, "").trim()
    })
  },
  {
    kind: "find_chat",
    requires_confirmation: false,
    test: /^(?:найди|покажи)\s+чат\s+(.+)$/iu,
    payload: (match) => ({ query: match[1]?.trim() ?? "" })
  },
  {
    kind: "speak_reply",
    requires_confirmation: false,
    test: /^(?:прочитай|озвучь)\s+(?:ответ|сообщение)[.!]?\s*$/iu,
    payload: () => ({})
  },
  {
    kind: "speak_reply",
    requires_confirmation: false,
    test: /^(?:прочитай|озвучь)\s+результат(?:\s+(?:задачи|koswork))?[.!]?$/iu,
    payload: () => ({ target: "work" })
  },
  {
    kind: "stop_speaking",
    requires_confirmation: false,
    test: /^(?:тихо|замолчи|останови\s+(?:озвучивание|чтение))[.!]?\s*$/iu,
    payload: () => ({})
  },
  {
    kind: "stop_task",
    requires_confirmation: false,
    test: /^(?:стоп|(?:останови|отмени)\s+(?:задачу|работу|поручение))[.!]?$/iu,
    payload: () => ({})
  },
  {
    kind: "pause_task",
    requires_confirmation: false,
    test: /^поставь (?:задачу|работу|поручение) на паузу[.!]?$/iu,
    payload: () => ({})
  },
  {
    kind: "resume_task",
    requires_confirmation: false,
    test: /^продолжи (?:задачу|работу|поручение)[.!]?$/iu,
    payload: () => ({})
  },
  {
    kind: "create_task",
    requires_confirmation: true,
    test: /^(?:поставь|создай)\s+задач[уию]\s*[:,-]?\s*(.+)$/iu,
    payload: (match) => ({ task: match[1]?.trim() ?? "" })
  },
  {
    kind: "clarify",
    requires_confirmation: false,
    test: /^(?:открой|перейди)\s+\S/iu,
    payload: () => ({})
  }
];

export type VoiceIntentResult =
  { matched: true; intent: VoiceIntent } | { matched: false; reason: "unknown" };

/** Recognize one final utterance. Only intents with explicit confirmation
 * requirements may reach a working mode; everything else stays local. */
export function recognizeVoiceIntent(utterance: string, name?: string): VoiceIntentResult {
  const text = utterance.trim();
  if (!text || text.length > 500) return { matched: false, reason: "unknown" };
  const phrase = stripAddress(text, name);
  for (const rule of RULES) {
    const match = rule.test.exec(phrase);
    if (match)
      return {
        matched: true,
        intent: {
          kind: rule.kind,
          payload: rule.payload(match),
          utterance: text,
          requires_confirmation: rule.requires_confirmation
        }
      };
  }
  return { matched: false, reason: "unknown" };
}
