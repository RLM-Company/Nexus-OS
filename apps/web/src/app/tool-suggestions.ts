import type { Skill } from "./skills/skill-model";
export type Insight = {
  skill_id: string;
  version: number;
  uses: number;
  passed: number | null;
  baseline?: { version: number; uses: number; passed: number } | null;
  issue: { label: string; count: number } | null;
  addition: string | null;
};
const ignore = new Set(
  "создай навык скилл инструмент ответ ответь напиши сделай этот этого меня нужно нужен помоги пожалуйста можешь просто основ опыт запрос инструкции версия задани результат create skill make please this with from".split(
    " "
  )
);
const words = (s: string) =>
  new Set(
    (
      s
        .toLowerCase()
        .replaceAll("ё", "е")
        .match(/[\p{L}\d]{4,}/gu) ?? []
    )
      .filter((w) => !ignore.has(w))
      .map((w) =>
        w.replace(/(иями|ами|ого|ями|ыми|ия|ий|ие|ов|ам|ом|ах|ую|ых|ы|а|и|у|е|я|о)$/u, "")
      )
      .filter((w) => w.length >= 4 && !ignore.has(w))
  );
const topics = [
  /сравн|сопостав|compar/i,
  /конспект|выжимк|резюмир|подведи итог|summar/i,
  /план(?:ир|а|ы|ом|у)?(?![а-я])|roadmap|action plan/i,
  /ревью|проверк[аи] кода|проверь код|code review/i,
  /письм|e-?mail/i,
  /источник|фактчек|факт[ыао]|fact[ -]check/i
];
// Only the current draft and the owner's private tool labels are compared locally.
export function suggestTools(draft: string, items: Skill[], reports: Insight[]) {
  const text = draft.trim().slice(0, 2000);
  if (!text) return [];
  const query = words(text);
  const candidates = items
    .map((skill) => {
      const label = skill.name + " " + skill.summary;
      const tags = words(label);
      const hits = [...query].filter((w) => tags.has(w)).length;
      const topic = topics.some((r) => r.test(text) && r.test(label));
      if (!hits && !topic) return null;
      const report = reports.find(
        (i) => i.skill_id === skill.id && i.version === skill.current_version
      );
      const score =
        report && report.passed !== null && report.uses >= 2 ? report.passed / report.uses : 0.5;
      return {
        skill,
        rank: Math.min(hits, 4) + Number(topic) + score,
        reason: hits ? "Совпадает с текстом задачи" : "Подходит по типу задачи"
      };
    })
    .filter((c) => c !== null);
  return candidates.sort((a, b) => b.rank - a.rank).slice(0, 3);
}
