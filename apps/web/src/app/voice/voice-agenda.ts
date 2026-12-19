import { value } from "./voice-shortcuts";
import { duration, stripAddress } from "./local-commands";

export type Entry = { kind: "alarm" | "reminder" | "timer"; due: number; label: string };
export type Agenda = { entries: Entry[]; started: number | null; elapsed: number };
export const empty: Agenda = { entries: [], started: null, elapsed: 0 };
const time = (when: number) =>
  new Date(when).toLocaleString("ru-RU", {
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
export function restoreAgenda(source: string | null): Agenda {
  if (!source) return empty;
  try {
    const a = JSON.parse(source) as Agenda;
    if (
      !a ||
      !Array.isArray(a.entries) ||
      a.entries.length > 100 ||
      !Number.isSafeInteger(a.elapsed) ||
      a.elapsed < 0 ||
      !(a.started === null || (Number.isSafeInteger(a.started) && a.started >= 0))
    )
      return empty;
    return {
      ...a,
      entries: a.entries.filter(
        (e) =>
          e &&
          (e.kind === "alarm" || e.kind === "reminder" || e.kind === "timer") &&
          typeof e.label === "string" &&
          e.label.length <= 300 &&
          Number.isSafeInteger(e.due) &&
          e.due > 0 &&
          e.due < 8e15
      )
    };
  } catch {
    return empty;
  }
}
export function replaceTimer(data: Agenda, due: number | null): Agenda | null {
  const entries = data.entries.filter((e) => e.kind !== "timer");
  if (due !== null) {
    if (entries.length >= 100) return null;
    entries.push({ kind: "timer", label: "Таймер", due });
  }
  return { ...data, entries: entries.sort((a, b) => a.due - b.due) };
}
export function stopwatch(a: Agenda, now: number) {
  const s = Math.floor(
    (a.elapsed + (a.started === null ? 0 : Math.max(0, now - a.started))) / 1000
  );
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
function nextClock(raw: string, now: number, tomorrow: boolean) {
  const m = /^(\d{1,2})(?:[:. ](\d{2}))?$/u.exec(raw);
  if (!m) {
    const words = raw.split(" ");
    for (let i = Math.min(2, words.length); i > 0; i--) {
      const hour = value(words.slice(0, i).join(" "));
      const minute = i === words.length ? 0 : value(words.slice(i).join(" "));
      if (
        hour !== null &&
        minute !== null &&
        Number.isInteger(hour) &&
        Number.isInteger(minute) &&
        hour >= 0 &&
        hour < 24 &&
        minute >= 0 &&
        minute < 60
      )
        return nextClock(hour + ":" + String(minute).padStart(2, "0"), now, tomorrow);
    }
    return null;
  }
  if (Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return null;
  const d = new Date(now);
  if (tomorrow) d.setDate(d.getDate() + 1);
  d.setHours(Number(m[1]), Number(m[2] ?? 0), 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  if (d.getHours() !== Number(m[1])) return null;
  return d.getTime();
}

export function agendaCommand(raw: string, name: string, a: Agenda, now: number) {
  const text = stripAddress(raw.trim(), name)
    .replace(/\s+/gu, " ")
    .replace(/[.!?]+$/u, "")
    .trim();
  const t = text.toLowerCase().replaceAll("ё", "е");
  const say = (answer: string, next = a) => ({ answer, next });
  if (/^(?:запусти|включи|продолжи) секундомер$/u.test(t))
    return a.started !== null
      ? say("Секундомер уже запущен.")
      : say("Секундомер запущен.", { ...a, started: now });
  if (/^(?:останови секундомер|поставь секундомер на паузу)$/u.test(t))
    return say("Секундомер остановлен. " + stopwatch(a, now), {
      ...a,
      started: null,
      elapsed: a.elapsed + Math.max(0, now - (a.started ?? now))
    });
  if (t === "сбрось секундомер")
    return say("Секундомер сброшен.", { ...a, started: null, elapsed: 0 });
  if (/^(?:секундомер|сколько на секундомере|покажи секундомер)$/u.test(t))
    return say("На секундомере " + stopwatch(a, now));
  if (/^(?:покажи|прочитай) (?:будильники|напоминания)$/u.test(t)) {
    const kind = t.endsWith("будильники") ? "alarm" : "reminder";
    const items = a.entries.filter((e) => e.kind === kind);
    return say(
      items.length
        ? items
            .slice(0, 5)
            .map((e) => time(e.due) + " — " + e.label)
            .join(". ")
        : "Записей нет."
    );
  }
  if (t === "отмени будильник" || t === "отмени напоминание") {
    const kind = t.endsWith("будильник") ? "alarm" : "reminder";
    const items = a.entries.filter((e) => e.kind === kind);
    if (items.length !== 1)
      return say(items.length ? "Выберите запись для отмены в списке." : "Нет такой записи.");
    return say("Отменено.", { ...a, entries: a.entries.filter((e) => e.kind !== kind) });
  }
  const alarm = /^(?:(?:поставь|заведи|установи) )?будильник (?:на )?(завтра )?(?:в )?(.+)$/u.exec(
    t
  );
  const reminder = /^напомни(?: мне)? (.+)$/iu.exec(text);
  if (!alarm && !reminder) return null;
  let due: number | null = null,
    label = "Будильник";
  if (alarm) due = nextClock(alarm[2]!, now, !!alarm[1]);
  if (reminder) {
    const body = reminder[1]!;
    const clock = /^(завтра )?в (\d{1,2}(?:[:.]\d{2})?)[, ]+(.+)$/iu.exec(body);
    const after = /^через (.+)$/iu.exec(body);
    if (clock) {
      due = nextClock(clock[2]!, now, !!clock[1]);
      label = clock[3]!;
    } else if (after) {
      const words = after[1]!.split(" ");
      for (let i = Math.min(12, words.length - 1); i > 0; i--) {
        const seconds = duration(words.slice(0, i).join(" ").replace(/,$/u, "").toLowerCase());
        if (seconds && !/^(?:и |\d|секунд|минут|час)/iu.test(words.slice(i).join(" "))) {
          due = now + seconds * 1000;
          label = words.slice(i).join(" ");
          break;
        }
      }
    }
  }
  if (!due || !label.trim() || label.length > 300)
    return say(
      "Уточните время. Например, «будильник на 07:30» или «напомни через пять минут проверить отчёт»."
    );
  if (a.entries.length >= 100) return say("Сначала удалите ненужные записи.");
  if (a.entries.some((e) => e.due === due && e.label === label))
    return say("Такая запись уже есть.");
  const item: Entry = { kind: alarm ? "alarm" : "reminder", due, label };
  return say((alarm ? "Будильник на " : "Напомню ") + time(due) + ".", {
    ...a,
    entries: [...a.entries, item].sort((x, y) => x.due - y.due)
  });
}
