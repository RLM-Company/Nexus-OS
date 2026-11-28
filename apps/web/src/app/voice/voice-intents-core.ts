/** Local intent recognition for ordinary Kosmora voice commands.
 * Pure phrase matching: no model call per frame, no network, no hidden reading.
 * An utterance that matches nothing stays "unknown" — the UI must clarify or
 * hand it to a work mode explicitly, never auto-dispatch a paid request. */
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
    test: /^(?:открой|перейди|покажи)\s+(?:раздел\s+)?(?:проект|чат|работ|koswork|koscode|stars|настройки|библиотеку|игры|сайты)/iu,
    payload: (match) => ({ target: match[0] ?? "" })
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
    test: /^(?:прочитай|озвучь)\s+(?:ответ|сообщение)\s*$/iu,
    payload: () => ({})
  },
  {
    kind: "stop_speaking",
    requires_confirmation: false,
    test: /^(?:тихо|замолчи|останови\s+(?:озвучивание|чтение))\s*$/iu,
    payload: () => ({})
  },
  {
    kind: "stop_task",
    requires_confirmation: false,
    test: /^(?:останови|отмени)\s+(?:задачу|работу|поручение)\s*$/iu,
    payload: () => ({})
  },
  {
    kind: "create_task",
    requires_confirmation: true,
    test: /^(?:поставь|создай)\s+задач[уию]\s*[:,-]?\s*(.+)$/iu,
    payload: (match) => ({ task: match[1]?.trim() ?? "" })
  }
];

export type VoiceIntentResult =
  { matched: true; intent: VoiceIntent } | { matched: false; reason: "unknown" };

/** Recognize one final utterance. Only intents with explicit confirmation
 * requirements may reach a working mode; everything else stays local. */
export function recognizeVoiceIntent(utterance: string): VoiceIntentResult {
  const text = utterance.trim();
  if (!text || text.length > 500) return { matched: false, reason: "unknown" };
  for (const rule of RULES) {
    const match = rule.test.exec(text);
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
