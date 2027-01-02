import { value } from "./voice-shortcuts";

type Scope = string | null | undefined;
export type VoiceControl = { kind: "sleep" | "invalid" } | { kind: "volume"; percent: number };
export function voiceControl(phrase: string, current: number): VoiceControl | null {
  if (phrase.length > 120) return null;
  const t = phrase
    .trim()
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[.!?]+$/u, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (/^(?:усни|перейди в спящий режим|выключи микрофон|заверши звонок)$/u.test(t))
    return { kind: "sleep" };
  if (/^(?:говори|сделай голос) (?:тише|громче)$/u.test(t))
    return {
      kind: "volume",
      percent: Math.min(100, Math.max(0, current + (t.endsWith("тише") ? -10 : 10)))
    };
  const match =
    /^(?:(?:установи|поставь|сделай) )?громкость (?:голоса|ответов)(?: на)? (.*?)(?:\s*%| процент(?:а|ов)?)?$/u.exec(
      t
    );
  if (!match) return null;
  const amount = value(match[1]!);
  return amount === null || !Number.isInteger(amount) || amount < 0 || amount > 100
    ? { kind: "invalid" }
    : { kind: "volume", percent: amount };
}
const key = (owner: Scope) =>
  "kosmora:voice-volume.v1" + (owner ? ":" + encodeURIComponent(owner) : "");
export function voiceVolume(owner?: Scope) {
  try {
    const raw = localStorage.getItem(key(owner));
    if (raw !== null && /^(?:100|[1-9]?\d)$/u.test(raw)) return Number(raw);
  } catch {
    /* Playback still works with the browser default. */
  }
  return 100;
}
export function saveVoiceVolume(owner: Scope, percent: number) {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return false;
  try {
    localStorage.setItem(key(owner), String(percent));
    window.dispatchEvent(new Event("kosmora-voice-volume"));
    return true;
  } catch {
    return false;
  }
}
