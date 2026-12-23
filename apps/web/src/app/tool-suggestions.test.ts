import { it, expect } from "vitest";
import { suggestTools, type Insight } from "./tool-suggestions";
const skills = [
  "Сравнение поставщиков",
  "Сравнение цен",
  "Подготовка письма",
  "Краткая выжимка",
  "Сравнение вариантов",
  "Сравнение тарифов"
].map((name, i) => ({ id: String(i), name, summary: "", updated_at: "", current_version: 2 }));
const result: Insight = {
  skill_id: "1",
  version: 2,
  uses: 3,
  passed: 3,
  issue: null,
  addition: null
};
it("suggests only relevant tools and ranks current evidence among equal matches", () => {
  const suggestions = suggestTools("Сравни услуги", skills, [result]);
  expect(suggestions.map((s) => s.skill.id)).toEqual(["1", "0", "4"]);
  expect(suggestTools("Сравни услуги", skills, [{ ...result, version: 1 }])[0]?.skill.id).toBe("0");
  expect(suggestTools("напиши письмо", skills, [result]).map((s) => s.skill.id)).toEqual(["2"]);
});
it("never endorses an unrelated tool on history alone", () => {
  for (const draft of ["", "помоги мне", "нарисуй комету"])
    expect(suggestTools(draft, skills, [result])).toEqual([]);
});
