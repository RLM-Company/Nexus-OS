// Time and timer grammar adapted from xarmaq/Jarvis core/reflexes.py (MIT).
// Copyright (c) 2026 Sviatoslav Akimov. See apps/web/public/third-party/jarvis.txt.
// TypeScript port: consume the entire command, reject mixed actions, no OS calls.
import { addressedText } from "./activation";
export type LocalCommand =
  | { kind: "clock" | "date" | "help" | "cancel" | "remaining" | "invalid" }
  | { kind: "start"; seconds: number };

const numbers = new Map<string, number>(
  Object.entries({
    один: 1,
    одну: 1,
    одна: 1,
    два: 2,
    две: 2,
    три: 3,
    четыре: 4,
    пять: 5,
    шесть: 6,
    семь: 7,
    восемь: 8,
    девять: 9,
    десять: 10,
    одиннадцать: 11,
    двенадцать: 12,
    тринадцать: 13,
    четырнадцать: 14,
    пятнадцать: 15,
    шестнадцать: 16,
    семнадцать: 17,
    восемнадцать: 18,
    девятнадцать: 19,
    двадцать: 20,
    тридцать: 30,
    сорок: 40,
    пятьдесят: 50
  })
);
export function duration(raw: string) {
  let input = raw
    .replace(/^полчаса(?=\s|$)/u, "30 минут")
    .replace(/^полтора часа(?=\s|$)/u, "90 минут");
  let total = 0,
    previous = Infinity;
  while (input) {
    const match =
      /^(?:(\d{1,5}|[а-я]+?)(?:\s+([а-я]+?))??\s*)??(час(?:а|ов)?|ч|минут(?:а|у|ы)?|мин|секунд(?:а|у|ы)?|сек)(?=$|\s|,)/u.exec(
        input
      );
    if (!match) return 0;
    const [, first, second, unit] = match;
    const factor = unit!.startsWith("ч") ? 3600 : unit!.startsWith("м") ? 60 : 1;
    if (factor >= previous) return 0;
    previous = factor;
    let n = first ? (numbers.get(first) ?? Number(first)) : 1;
    if (second) {
      const ones = numbers.get(second);
      if (!ones || ones > 9 || !first || !numbers.has(first) || n < 20 || n % 10 !== 0) return 0;
      n += ones;
    }
    if (!Number.isInteger(n) || n <= 0) return 0;
    total += n * factor;
    if (total > 86400) return 0;
    input = input.slice(match[0].length).trimStart();
    if (input) {
      input = input.replace(/^(?:,\s*|и\s+)/u, "");
      if (!input) return 0;
    }
  }
  return total;
}

export function stripAddress(text: string, name?: string) {
  return (addressedText(text, name) ?? text).replace(/^пожалуйста[,\s]+/iu, "");
}

export function localCommand(text: string, name?: string): LocalCommand | null {
  if (text.length > 500) return null;
  const t = stripAddress(text.trim(), name)
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[.?!]+$/u, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (
    /^(?:сколько (?:сейчас )?времени|который час|время|который сейчас час|what time is it)$/u.test(
      t
    )
  )
    return { kind: "clock" };
  if (
    /^(?:какое сегодня число|какая сегодня дата|какой сегодня день(?: недели)?|сегодняшняя дата)$/u.test(
      t
    )
  )
    return { kind: "date" };
  if (/^(?:голосовые команды|что ты умеешь голосом|помощь по командам)$/u.test(t))
    return { kind: "help" };
  if (/^(?:отмени|сними|убери|останови|выключи) таймер$/u.test(t)) return { kind: "cancel" };
  if (
    /^(?:сколько (?:времени )?осталось (?:на таймере|до конца таймера)|проверь таймер|таймер)$/u.test(
      t
    )
  )
    return { kind: "remaining" };
  const start = /^(?:(?:поставь|заведи|установи|запусти) )?таймер(?: на)?(?: (.+))?$/u.exec(t);
  if (!start) return null;
  const seconds = duration(start[1] ?? "");
  return seconds ? { kind: "start", seconds } : { kind: "invalid" };
}

function remainingTime(seconds: number) {
  const parts: string[] = [];
  const plural = new Intl.PluralRules("ru");
  for (const [size, one, few, many] of [
    [3600, "час", "часа", "часов"],
    [60, "минута", "минуты", "минут"],
    [1, "секунда", "секунды", "секунд"]
  ] as const) {
    const n = Math.floor(seconds / size);
    seconds %= size;
    if (!n) continue;
    const form = plural.select(n);
    parts.push(n + " " + (form === "one" ? one : form === "few" ? few : many));
  }
  return "На таймере " + parts.join(" ") + ".";
}

export function answerLocal(cmd: LocalCommand, now: number, deadline: number | null) {
  const date = new Date(now);
  const active = deadline !== null && deadline > now;
  const time = (d: Date) =>
    d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const keep = (answer: string) => ({ answer, deadline });
  switch (cmd.kind) {
    case "clock":
      return keep("Сейчас " + time(date) + ".");
    case "date":
      return keep(
        "Сегодня " +
          date
            .toLocaleDateString("ru-RU", {
              weekday: "long",
              day: "numeric",
              month: "long",
              year: "numeric"
            })
            .replace(/\s*г\.?$/u, " года") +
          "."
      );
    case "help":
      return keep(
        "Скажите «Который час?», «Таймер на пять минут», «Отмени таймер», «Открой настройки» или «Прочитай ответ»."
      );
    case "invalid":
      return keep("Укажите время от секунды до суток. Например, «таймер на пять минут».");
    case "remaining":
      return keep(
        active
          ? remainingTime(Math.ceil((deadline - now) / 1000))
          : deadline === null
            ? "Таймер не запущен."
            : "Время вышло."
      );
    case "cancel":
      return { deadline: null, answer: active ? "Таймер отменён." : "Нет активного таймера." };
    case "start": {
      if (active) return keep("Таймер уже запущен. Сначала отмените его.");
      const end = now + cmd.seconds * 1000;
      return {
        deadline: end,
        answer: "Таймер до " + time(new Date(end)) + ". Оставьте окно помощника открытым."
      };
    }
  }
}
