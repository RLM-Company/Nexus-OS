import { createHash } from "node:crypto";
import { skillCommand, skillContainsCredential, type ChatSkillSnapshot } from "@cosmora/contracts";
import { OwnerSkillError, type GeneralChatStore, type OwnerSkillStore } from "@cosmora/db";

type Sample = ReturnType<GeneralChatStore["skills"]["experience"]>[number];
type Recipe = { name: string; summary: string; instructions: string };
const patterns = [
  {
    match: /сравни|сопостав|compare/i,
    name: "Сравнение вариантов",
    steps:
      "Выбери общие критерии. Приведи варианты к одинаковым единицам. Выдели различия, компромиссы и обоснуй выбор."
  },
  {
    match: /резюм|конспект|кратк(?:о|ий|ая)|выжимк|summari[sz]e/i,
    name: "Краткая выжимка",
    steps:
      "Выдели главную мысль и опорные факты. Сохрани числа, оговорки и важные исключения. Отдели вывод от исходных фактов."
  },
  {
    match: /составь план|план работ|план действ|разбей на (?:шаги|задачи)|action plan/i,
    name: "План действий",
    steps:
      "Уточни цель и критерий готовности. Раздели работу на этапы, укажи зависимости и способ проверки каждого результата."
  },
  {
    match: /проверь код|ревью кода|code review|review the code/i,
    name: "Проверка кода",
    steps:
      "Сопоставь код с требованиями. Сначала опиши воспроизводимые дефекты, затем предложи точечные исправления и регрессионные проверки."
  },
  {
    match: /письм[оа]|напиши ответ|draft an email/i,
    name: "Подготовка письма",
    steps:
      "Определи адресата и цель. Дай тему, основной текст и следующий шаг. Не придумывай реквизиты и не отправляй письмо."
  }
];
function fingerprint(row: Sample) {
  const parents = JSON.parse(row.skills) as ChatSkillSnapshot[];
  if (
    row.project ||
    skillCommand(row.question) ||
    row.answer.trim().length < 80 ||
    /не (?:могу|удалось)|недостаточно данных|уточните|i can.t|i cannot/i.test(row.answer)
  )
    return;
  const category = patterns.find((p) => p.match.test(row.question));
  if (!category && parents.length < 2) return;
  const signature = JSON.stringify([category?.name, parents.map((p) => [p.skill_id, p.version])]);
  return { category, parents, signature };
}
function receipt(key: string) {
  const hex = createHash("sha256")
    .update("kosmora.tool.v1/" + key)
    .digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32)
  ].join("-");
}
const risky =
  /(?:https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.|\d[\d ()-]{8,}\d|(?:sk-|gh[pousr]_|github_pat_)\S{8,}|(?:api[_ -]?key|password|token|пароль|токен)\s*[:=]|bearer\s+\S+|\x60\x60\x60|<\/?(?:script|iframe)|[\p{Cf}])/iu;
function authored(raw: string, parents: ChatSkillSnapshot[]): Recipe | undefined {
  const [head, ...lines] = raw.trim().split(/\r?\n/);
  const name = /^#{1,2}\s+(.{2,80})$/.exec(head ?? "")?.[1]?.trim();
  const steps = lines.map((t) => t.trim()).filter(Boolean);
  if (
    !name ||
    name.length < 2 ||
    name.length > 80 ||
    steps.length < 2 ||
    steps.length > 10 ||
    !steps.every((v, i) => new RegExp("^" + (i + 1) + "[.)]\\s+.{4,}$").test(v)) ||
    risky.test(raw)
  )
    return;
  return {
    name,
    summary: parents.length
      ? "По запросу · на основе " +
        parents
          .map((p) => p.name + " v" + p.version)
          .join(", ")
          .slice(0, 180)
      : "По запросу · инструкция Kosmora",
    instructions: steps.join("\n")
  };
}
function automatic(current: Sample, history: Sample[]) {
  const pattern = fingerprint(current);
  if (!pattern) return;
  const previous = history.find(
    (old) => old.id !== current.id && fingerprint(old)?.signature === pattern.signature
  );
  if (!previous) return;
  const { category, parents, signature } = pattern;
  // Discover shared form only. Never copy a question, answer or embedded command.
  const both = (test: RegExp) => test.test(current.answer) && test.test(previous.answer);
  const form = both(/^\s*\|.*\|.*\|/m)
    ? "Представь результат в таблице."
    : both(/^\s*\d+[.)]\s/m)
      ? "Оформи результат нумерованными шагами."
      : both(/^\s*[-*]\s/m)
        ? "Сгруппируй результат в маркированный список."
        : "Начни с короткого итога.";
  if (
    parents.some(
      (p) => p.summary.startsWith("Из опыта ·") || risky.test(p.instructions + " " + p.name)
    )
  )
    return;
  const title = category?.name ?? "Комбинация навыков";
  const names = parents.map((p) => p.name).join(" + ");
  const body = [
    category?.steps,
    ...parents.map((p) => p.name + " (v" + p.version + "). " + p.instructions),
    form,
    "Проверь, что ответ удовлетворяет текущей задаче. Отметь, каких данных не хватает."
  ]
    .filter(Boolean)
    .join("\n");
  return {
    key: "auto/" + signature,
    completedRuns: [previous.id, current.id] as const,
    recipe: {
      name: (names ? title + " · " + names : title).slice(0, 80),
      summary: "Из опыта · два завершённых задания в одном чате. " + form,
      instructions: body
    }
  };
}
export function learnTool(
  chats: GeneralChatStore,
  library: OwnerSkillStore,
  owner: string,
  run: string,
  explicit: boolean
) {
  const [row, ...history] = chats.skills.experience(run, owner);
  if (!row || row.id !== run || explicit !== skillCommand(row.question) || row.project)
    return { status: "ineligible" };
  const parents = JSON.parse(row.skills) as ChatSkillSnapshot[];
  const auto = explicit ? undefined : automatic(row, history);
  const recipe = explicit ? authored(row.answer, parents) : auto?.recipe;
  if (!recipe || parents.some(skillContainsCredential) || skillContainsCredential(recipe))
    return { status: explicit ? "needs_revision" : "insufficient" };
  if (Buffer.byteLength(JSON.stringify(recipe)) > 14000) return { status: "too_large" };
  const id = receipt(auto?.key ?? "request/" + run);
  try {
    const existing = library.creation(owner, id);
    if (existing) return { status: "existing", skill: existing };
    const all = library.list(owner);
    if (
      parents.some((p) => !all.some((s) => s.id === p.skill_id && s.current_version === p.version))
    )
      return { status: "changed" };
    if (!explicit && (all.length >= 45 || all.some((s) => s.name === recipe.name)))
      return { status: "skipped" };
    return { status: "created", skill: library.create(owner, recipe, id, auto?.completedRuns) };
  } catch (e) {
    if (e instanceof OwnerSkillError && e.code === "CREATION_DELETED") return { status: "deleted" };
    throw e;
  }
}
