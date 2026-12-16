import { expect, it } from "vitest";
import {
  researchContinuations,
  researchContinuationDelta,
  type StructuredReportInput
} from "@cosmora/contracts/research-evidence";

const source = (url: string, text: string, digest?: string, reuse?: string) => ({
  url,
  status: "read",
  passages: [text],
  ...(digest ? { content_digest: digest } : {}),
  ...(reuse ? { reused_from_run_id: reuse } : {})
});
const quote = "Годовой тариф Alpha составляет 50 рублей за подписку.";
const fixture: StructuredReportInput = {
  question: "Годовой тариф Alpha",
  status: "completed",
  sources: [
    source("https://a.example.org", quote),
    source("https://b.example.org", quote.replace("50", "70"))
  ],
  candidates: [],
  next_index: 0,
  planned_queries: ["История подписки"],
  answer: {
    summary: [],
    disagreements: [],
    gaps: ["Нет данных за прошлый год"],
    follow_up_questions: ["Какая была стоимость?", "Какая была стоимость?"]
  }
};

it("prepares deduplicated editable continuation questions from actual saved gaps and evidence", () => {
  const drafts = researchContinuations(fixture);
  expect(drafts.map((item) => item.kind)).toEqual(["question", "gap", "aspect", "conflict"]);
  expect(drafts.every((item) => item.question.includes(fixture.question))).toBe(true);
  expect(drafts.find((item) => item.kind === "conflict")?.question).toContain("70 рублей");
  expect(researchContinuations({ ...fixture, status: "paused" })).toEqual([]);
});

it("bounds long drafts without broken Unicode and does not invent a missing model answer", () => {
  const drafts = researchContinuations({
    ...fixture,
    question: "А".repeat(1099) + "😀",
    answer: null
  });
  expect(drafts.every((item) => item.question.length <= 2000 && item.question.isWellFormed())).toBe(
    true
  );
  expect(drafts.some((item) => item.kind === "question" || item.kind === "gap")).toBe(false);
});

it("distinguishes reused, unchanged, changed, unknown, new and absent saved snapshots", () => {
  const url = (id: string) => "https://example.org/" + id;
  const parent = ["a", "b", "c", "d", "e"].map((id) =>
    source(url(id), quote, id === "d" ? undefined : "old")
  );
  const child = [
    source(url("a"), quote, "old", "parent"),
    source(url("b"), quote, "old"),
    source(url("c"), quote, "changed"),
    source(url("d"), quote, "new"),
    source(url("f"), quote, "new"),
    { ...source(url("e"), quote, "old"), status: "failed" }
  ];
  expect(researchContinuationDelta(parent, child)).toEqual({
    newSources: 1,
    reusedSnapshots: 1,
    sameDigest: 1,
    changedDigest: 1,
    unknownVersion: 1,
    absentParentSources: 1
  });
});
