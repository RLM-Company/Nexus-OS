import { expect, it } from "vitest";
import { structuredResearchReport } from "@cosmora/contracts/research-evidence";
import { researchHtml, researchMarkdown, type ResearchRun } from "@cosmora/core";

const quote = "Годовой тариф Alpha составляет 50 рублей за подписку.";
const fixture: ResearchRun = {
  id: "run",
  owner_id: "owner",
  actor_id: "owner",
  project_id: "project",
  question: "Годовой тариф Alpha",
  search_mode: "deep_research",
  status: "completed",
  stage: "done",
  candidates: [],
  next_index: 0,
  sources: [quote, quote.replace("50", "70")].map((text, i) => ({
    title: "Тариф",
    url: "https://example.org/" + i,
    snippet: "",
    status: "read",
    passages: [text],
    checked_at: "2026-12-10T00:00:00Z"
  })),
  attempts: 1,
  error_code: null,
  answer: {
    summary: [
      { text: "<script>unsafe</script>", citations: [{ source_id: "S1", excerpt_id: "E1" }] }
    ],
    disagreements: [],
    gaps: ["Нет данных за предыдущий год"],
    follow_up_questions: ["Как менялась стоимость подписки?"]
  },
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z"
};

it("builds stable sections from saved facts and preserves evidence identifiers", () => {
  const sections = structuredResearchReport(fixture);
  expect(sections.map((s) => s.id)).toEqual([
    "purpose",
    "method",
    "findings",
    "aspects",
    "conflicts",
    "limits",
    "next",
    "evidence"
  ]);
  expect(sections.find((s) => s.id === "findings")?.items[0]?.references).toEqual(["S1:E1"]);
  expect(
    sections
      .find((s) => s.id === "conflicts")
      ?.items.some((item) => item.references.includes("S2:E1"))
  ).toBe(true);
  expect(
    sections
      .find((s) => s.id === "limits")
      ?.items.some((item) => item.text.includes("Нет данных за предыдущий год"))
  ).toBe(true);
});

it("marks unfinished and unsynthesized reports without inventing conclusions", () => {
  const sections = structuredResearchReport({ ...fixture, status: "paused", answer: null });
  expect(sections.find((s) => s.id === "purpose")?.items[1]?.text).toContain("Предварительный");
  expect(sections.find((s) => s.id === "findings")?.items[0]?.text).toContain("выводов нет");
  expect(
    sections
      .find((s) => s.id === "limits")
      ?.items.some((item) => item.text.includes("Модельный синтез отсутствует"))
  ).toBe(true);
});

it("exports matching report navigation and escaped claims without changing legacy modes", () => {
  const markdown = researchMarkdown(fixture);
  const html = researchHtml(fixture);
  expect(markdown).toContain("[Методология](#report-method)");
  expect(markdown).toContain('<a id="report-method"></a>');
  expect(html).toContain('href="#report-method"');
  expect(html).toContain('id="report-method"');
  expect(html).toContain('href="#excerpt-S1-E1"');
  expect(html).not.toContain("<script>unsafe</script>");
  expect(researchMarkdown({ ...fixture, search_mode: "search" })).not.toContain("#report-method");
  expect(researchHtml({ ...fixture, search_mode: "deep_search" })).not.toContain(
    'id="report-method"'
  );
});
