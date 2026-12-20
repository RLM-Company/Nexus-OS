import { stripAddress } from "./local-commands";

const units =
  "ноль один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать".split(
    " "
  );
const tens = "двадцать тридцать сорок пятьдесят шестьдесят семьдесят восемьдесят девяносто".split(
  " "
);
const genitive = new Map<string, string>();
for (const [forms, values] of [
  [
    "нуля одного двух трех четырех пяти шести семи восьми девяти десяти одиннадцати двенадцати тринадцати четырнадцати пятнадцати шестнадцати семнадцати восемнадцати девятнадцати",
    units
  ],
  ["двадцати тридцати сорока пятидесяти шестидесяти семидесяти восьмидесяти девяноста", tens]
] as const)
  forms.split(" ").forEach((word, i) => genitive.set(word, values[i]!));
const hundreds = "сто двести триста четыреста пятьсот шестьсот семьсот восемьсот девятьсот".split(
  " "
);
"ста двухсот трехсот четырехсот пятисот шестисот семисот восьмисот девятисот"
  .split(" ")
  .forEach((word, i) => genitive.set(word, hundreds[i]!));
export function value(text: string) {
  if (/^-?\d{1,7}(?:[.,]\d{1,4})?$/.test(text)) return Number(text.replace(",", "."));
  const words = text.split(" ").map((word) => genitive.get(word) ?? word);
  const h = hundreds.indexOf(words[0] ?? "") + 1;
  if (h) words.shift();
  const t = tens.indexOf(words[0] ?? "");
  if (t >= 0) words.shift();
  if (words.length > 1) return null;
  const u = words.length ? units.indexOf(words[0]!) : 0;
  if (u < 0 || (u > 9 && t >= 0) || (words.length && u === 0 && (h || t >= 0))) return null;
  return h * 100 + (t < 0 ? 0 : (t + 2) * 10) + u;
}

function calculate(text: string) {
  const m =
    /^(.+?) (плюс|минус|умножить на|разделить на|поделить на|процент(?:а|ов)? от|% от|[+*/×÷-]) (.+)$/u.exec(
      text
    );
  if (!m) return null;
  const a = value(m[1]!),
    b = value(m[3]!);
  if (a === null || b === null) return null;
  let result: number;
  switch (m[2]) {
    case "плюс":
    case "+":
      result = a + b;
      break;
    case "минус":
    case "-":
      result = a - b;
      break;
    case "умножить на":
    case "*":
    case "×":
      result = a * b;
      break;
    case "поделить на":
    case "разделить на":
    case "÷":
    case "/":
      if (b === 0) return "На ноль делить нельзя.";
      result = a / b;
      break;
    default:
      result = (a * b) / 100;
  }
  const formatted = result.toLocaleString("ru-RU", { maximumFractionDigits: 8 });
  return result !== 0 && Math.abs(result) < 1e-8 ? null : "Получается " + formatted + ".";
}

export function quickAnswer(raw: string, name: string, now: Date) {
  if (raw.length > 300) return null;
  const text = stripAddress(raw.trim(), name)
    .toLowerCase()
    .replace(/ё/gu, "е")
    .replace(/\s+/gu, " ")
    .replace(/[?!.]+$/u, "")
    .trim();
  const math = /^(?:посчитай|вычисли|сколько будет|сколько получится)[:,]? (.+)$/u.exec(text);
  if (math) return calculate(math[1]!);
  const calendar =
    /^(?:какое (?:будет |было )?число|какой (?:будет |был )?день(?: недели)?|какая (?:будет |была )?дата) (завтра|послезавтра|вчера|позавчера|через (.+) (?:день|дня|дней))$/u.exec(
      text
    );
  if (!calendar) return null;
  const offset = calendar[2]
    ? value(calendar[2])
    : new Map([
        ["вчера", -1],
        ["позавчера", -2],
        ["завтра", 1],
        ["послезавтра", 2]
      ]).get(calendar[1]!);
  if (offset == null || !Number.isInteger(offset) || offset > 3650 || (calendar[2] && offset < 0))
    return null;
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  return date
    .toLocaleDateString("ru-RU", {
      weekday: "long",
      day: "numeric",
      month: "long",
      year: "numeric"
    })
    .replace(/\s*г\.?$/u, " года.");
}

// Only an explicit prefix prepares a draft. Never execute a transcript.
export function computerGoal(raw: string, name: string) {
  const text = stripAddress(raw.trim(), name);
  if (
    /^(?:открой|запусти) (?:калькулятор|блокнот|проводник|браузер|телеграм|эксель|ворд|хром|chrome|telegram|word|excel)[.!]?$/iu.test(
      text
    )
  )
    return text;
  const match =
    /^(?:на (?:моем |моём )?(?:компьютере|пк)(?=[,:—]|\s+(?:открой|найди|сделай|создай|запусти|проверь|покажи|подготовь|собери|закрой|сохрани|перемести|скопируй|выполни)(?:\s|$))|задача для (?:компьютера|пк)|поручи компьютеру)(?:[\s,:—-]+|$)/iu.exec(
      text
    );
  if (!match) return null;
  return text.slice(match[0].length).trim();
}

export function spokenText(input: string) {
  return input
    .slice(0, 12000)
    .replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/gu, " Код приведён в чате. ")
    .replace(/!?\[([^\]\n]{1,300})\]\(https?:\/\/[^\s)]+\)/giu, "$1")
    .replace(/https?:\/\/\S+/giu, "ссылка в чате")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-*])\s+/gmu, "")
    .replace(/\*\*|__|\x60/gu, "")
    .replace(/\n{2,}/gu, "\n")
    .trim();
}
