import { skillCommand, type ChatSkillSnapshot } from "@cosmora/contracts";
import { evaluateSkillResult } from "@cosmora/core";
import type { GeneralChatStore, OwnerSkillStore } from "@cosmora/db";

type Sample = ReturnType<GeneralChatStore["skills"]["reviewSamples"]>[number];
type Check = { label: string; fix: string; ok: boolean };
const literal = (text: string, pattern: RegExp) =>
  Array.from(text.matchAll(pattern), (m) => m[1]!.trim())
    .filter(Boolean)
    .slice(0, 32);

function hasTable(answer: string) {
  const rows = answer.split("\n").map((line) =>
    line
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim())
  );
  return rows.some(
    (row, i) =>
      row.length > 1 &&
      row.every((cell) => /^:?-{3,}:?$/.test(cell)) &&
      [rows[i - 1], rows[i + 1]].every(
        (other) => other?.length === row.length && other.some(Boolean)
      )
  );
}

// Recognize explicit directives only. A successful response is not evidence that it followed a rule.
export function checksFor(instructions: string, answer: string): Check[] {
  const text = instructions.toLowerCase().replace(/ё/g, "е");
  const facts = literal(
    instructions,
    /^(?:\d+[.)]\s*)?(?:обязательно включи|добавь дословно|сохрани дословно|must include)\s*[: ]\s*[«"]([^»"\n]{1,500})[»"]/gimu
  );
  const forbidden = literal(
    instructions,
    /^(?:\d+[.)]\s*)?(?:не используй|не упоминай|never include)\s*[: ]\s*[«"]([^»"\n]{1,500})[»"]/gimu
  );
  const plain =
    /(?:^|\n)(?:\d+[.)] )?(?:без списков|пиши без списков|сплошным текстом|plain text only)/u.test(
      text
    );
  const list =
    /(?:^|\n)(?:\d+[.)] )?(?:сгруппируй результат в маркированный список|ответь списком|используй маркированный список|формат: список|use bullet points)/u.test(
      text
    );
  const numbered =
    /(?:^|\n)(?:\d+[.)] )?(?:оформи результат нумерованными шагами|используй нумерованный список|формат: нумерованный список)/u.test(
      text
    );
  const table =
    /(?:^|\n)(?:\d+[.)] )?(?:представь результат в таблице|ответь таблицей|формат: таблица|use a markdown table)/u.test(
      text
    );
  const checks: Check[] = [];
  const report = evaluateSkillResult({
    source: instructions,
    answer,
    format: list ? "bullets" : plain ? "plain" : "any",
    required_facts: facts,
    forbidden
  });
  const passed = (criterion: string) =>
    report.checks.some((c) => c.criterion === criterion && c.passed);
  if (facts.length)
    checks.push({
      label: "Пропущена обязательная фраза",
      fix: "Сверь все обязательные фразы с готовым текстом и восстанови пропущенные дословно.",
      ok: passed("facts_preserved")
    });
  if (forbidden.length)
    checks.push({
      label: "Встречается запрещённая фраза",
      fix: "Перед отправкой найди запрещённые в инструкции выражения и переформулируй их.",
      ok: passed("constraints_followed")
    });
  if ([list, plain, table, numbered].filter(Boolean).length === 1) {
    if (table)
      checks.push({
        label: "Нет таблицы",
        fix: "Проверь, что в Markdown-таблице есть строка заголовков, разделитель и хотя бы одна строка данных.",
        ok: hasTable(answer)
      });
    if (numbered)
      checks.push({
        label: "Нет нумерации",
        fix: "Пронумеруй каждый шаг отдельной строкой, начиная с 1. Проверь последовательность номеров.",
        ok: /^\s*1[.)]\s+\S/m.test(answer)
      });
    if (list || plain)
      checks.push({
        label: list ? "Нет списка" : "Есть лишний список",
        fix: list
          ? "Проверь, что каждый пункт начинается с маркера на новой строке."
          : "Перепиши пункты связными абзацами без маркеров и нумерации.",
        ok: passed("format")
      });
  }
  const max = /^(?:\d+[.)] )?(?:не более|максимум) ([1-9]\d{0,4}) (?:знаков|символов)/mu.exec(
    text
  )?.[1];
  if (max)
    checks.push({
      label: "Превышена длина",
      fix: "Пересчитай символы вместе с пробелами и сократи текст до заданного предела, сохраняя смысл.",
      ok: [...answer].length <= Number(max)
    });
  return checks;
}

export function skillInsights(samples: Sample[], library: OwnerSkillStore, owner: string) {
  const catalog = new Map(library.list(owner).map((s) => [s.id, s.current_version]));
  const groups = new Map<
    string,
    {
      skill: ChatSkillSnapshot;
      answers: string[];
      uses: number;
      passed: number | null;
      misses: Map<string, { label: string; count: number }>;
    }
  >();
  for (const sample of samples) {
    if (skillCommand(sample.question)) continue;
    const [skill] = JSON.parse(sample.skills) as ChatSkillSnapshot[];
    if (!skill || !catalog.has(skill.skill_id)) continue;
    const key = skill.skill_id + "/" + skill.version;
    let group = groups.get(key);
    if (!group) {
      group = { skill, answers: [], uses: 0, passed: null, misses: new Map() };
      groups.set(key, group);
    }
    group.uses++;
    group.answers.push(sample.answer);
    const checks = checksFor(skill.instructions, sample.answer);
    if (!checks.length) continue;
    group.passed = (group.passed ?? 0) + Number(checks.every((c) => c.ok));
    for (const c of checks.filter((c) => !c.ok)) {
      group.misses.set(c.fix, { label: c.label, count: (group.misses.get(c.fix)?.count ?? 0) + 1 });
    }
  }
  return [...groups.values()].map(({ skill, uses, passed, misses }) => {
    // Apply this revision's rules to both cohorts, even if the previous rules differed.
    const prior = groups.get(skill.skill_id + "/" + (skill.version - 1));
    const baseline =
      prior && passed !== null && catalog.get(skill.skill_id) === skill.version
        ? {
            version: prior.skill.version,
            uses: prior.uses,
            passed: prior.answers.filter((answer) =>
              checksFor(skill.instructions, answer).every((c) => c.ok)
            ).length
          }
        : null;
    const worst = [...misses].sort((a, b) => b[1].count - a[1].count)[0];
    const addition =
      worst &&
      worst[1].count >= 2 &&
      catalog.get(skill.skill_id) === skill.version &&
      skill.version < 20 &&
      !skill.instructions.includes(worst[0]) &&
      new TextEncoder().encode(JSON.stringify(skill)).length + Buffer.byteLength(worst[0]) + 100 <
        16000
        ? "Самопроверка. " + worst[0]
        : null;
    return {
      skill_id: skill.skill_id,
      version: skill.version,
      uses,
      passed,
      baseline,
      issue: worst?.[1] ?? null,
      addition
    };
  });
}
