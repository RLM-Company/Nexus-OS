import { createHash } from "node:crypto";
import { serviceSourceForModel } from "./model-source.js";
export const digest = (data: string) => createHash("sha256").update(data).digest("hex");
export const asRecord = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw Error("SERVICE_INVALID_RESPONSE");
  return v as Record<string, unknown>;
};
const clean = (value: string) =>
  value
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
export function recipients(raw: string) {
  const values = raw.split(/[,;]/u).map((v) => v.trim().toLowerCase());
  if (
    !values.length ||
    values.length > 10 ||
    new Set(values).size !== values.length ||
    values.some(
      (v) =>
        v.length > 254 ||
        v.includes("..") ||
        !/^[a-z0-9_+-](?:[a-z0-9.+_-]{0,62}[a-z0-9_+-])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(
          v
        )
    )
  )
    throw Error("SERVICE_INVALID_GUESTS");
  return values;
}
export function readLetter(envelope: unknown, id: string) {
  const letter = asRecord(serviceSourceForModel("gmail", "read", envelope));
  if (
    letter.source_id !== id ||
    letter.content_status !== "available" ||
    !Array.isArray(letter.body_parts) ||
    !Array.isArray(letter.headers)
  )
    throw Error("SERVICE_MAIL_INCOMPLETE");
  const headers = (letter.headers as unknown[]).map(asRecord);
  const header = (name: string) => {
    const value = headers.find((h) => h.name === name)?.value;
    return typeof value === "string" ? clean(value) : "";
  };
  const text = (letter.body_parts as unknown[])
    .map(asRecord)
    .map((part) => {
      if (part.mime_type !== "text/plain" || typeof part.text !== "string")
        throw Error("SERVICE_MAIL_INCOMPLETE");
      return part.text;
    })
    .join("\n")
    .trim();
  if (!text) throw Error("SERVICE_MAIL_INCOMPLETE");
  const subject = header("subject").slice(0, 160) || "Обсуждение письма";
  const from = header("from").slice(0, 320);
  const sender = from.match(/<([^<>]+)>$/u)?.[1] ?? from;
  let address = "";
  try {
    address = recipients(sender).length === 1 ? sender : "";
  } catch {
    /* owner supplies a mailbox */
  }
  const lines = text.split(/\r?\n/u).map(clean).filter(Boolean);
  const points = lines
    .filter((line) => /[?？]|срок|обсуди|нужно|прошу|соглас|предлага|deadline|please/iu.test(line))
    .slice(0, 6);
  const excerpt = (points.length ? points : lines.slice(0, 4))
    .map((s) => "- " + s.slice(0, 360))
    .join("\n");
  const attachments = Array.isArray(letter.attachments) ? letter.attachments.length : 0;
  const memo = [
    "Подготовка к встрече",
    subject,
    "Отправитель: " + from,
    "Письмо Gmail: " + id,
    "",
    "Выдержки из письма",
    excerpt,
    "",
    "К обсуждению",
    "1. Уточнить запрос и ожидаемый результат.",
    "2. Согласовать ответственного и срок.",
    "3. Записать решение и следующий шаг.",
    ...(attachments ? ["", "Вложения не открывались. Количество: " + attachments] : [])
  ].join("\n");
  return {
    subject,
    from,
    address,
    memo,
    source: digest(JSON.stringify([id, from, subject, text, letter.attachments]))
  };
}
function formatter(zone: string) {
  try {
    return new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    });
  } catch {
    throw Error("SERVICE_INVALID_ZONE");
  }
}
export const local = (ts: number, zone: string) => formatter(zone).format(ts).replace(" ", "T");
export function instant(wall: string, zone: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/u.test(wall)) throw Error("SERVICE_INVALID_TIME");
  const naive = Date.parse(wall + "Z");
  if (!Number.isFinite(naive)) throw Error("SERVICE_INVALID_TIME");
  const fmt = formatter(zone);
  const offsets = new Set(
    [-86400000, 0, 86400000].map((delta) => {
      const time = naive + delta;
      return Date.parse(fmt.format(time).replace(" ", "T") + "Z") - time;
    })
  );
  const matches = Array.from(offsets, (offset) => naive - offset).filter(
    (t) => local(t, zone) === wall
  );
  if (matches.length !== 1) throw Error("SERVICE_INVALID_TIME");
  return matches[0]!;
}
export function findSlot(
  result: unknown,
  earliest: number,
  zone: string,
  duration: number,
  exact = false
) {
  const page = asRecord(asRecord(result).data);
  if (page.nextPageToken || page.error || !Array.isArray(page.items))
    throw Error("SERVICE_CALENDAR_INCOMPLETE");
  const calendarZone = typeof page.timeZone === "string" ? page.timeZone : zone;
  const endpoint = (v: unknown) => {
    const raw = asRecord(v);
    if (typeof raw.date === "string") return instant(raw.date + "T00:00", calendarZone);
    if (typeof raw.dateTime === "string" && /(Z|[+-]\d\d:\d\d)$/u.test(raw.dateTime)) {
      const value = Date.parse(raw.dateTime);
      if (Number.isFinite(value)) return value;
    }
    throw Error("SERVICE_CALENDAR_INCOMPLETE");
  };
  const blocks = (page.items as unknown[])
    .map(asRecord)
    .filter((e) => e.status !== "cancelled" && e.transparency !== "transparent")
    .map((e) => {
      const start = endpoint(e.start),
        end = endpoint(e.end);
      if (end <= start) throw Error("SERVICE_CALENDAR_INCOMPLETE");
      return { start, end };
    });
  for (let step = 0; step <= (exact ? 0 : 480 - duration); step += 15) {
    const start = earliest + step * 60000,
      end = start + duration * 60000;
    if (local(end - 1, zone).slice(0, 10) !== local(earliest, zone).slice(0, 10)) break;
    if (!blocks.some((b) => start < b.end && end > b.start)) return { start, end };
  }
  throw Error("SERVICE_CALENDAR_BUSY");
}
export function checkedLine(value: string) {
  if (!value.trim() || /[\p{Cc}\p{Cf}<>]/u.test(value)) throw Error("SERVICE_INVALID_INVITE");
  return value.trim();
}
