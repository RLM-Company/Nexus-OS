import { expect, it } from "vitest";
import { researchHtml, researchMarkdown, type ResearchRun } from "@cosmora/core";
import {
  auditResearchClaims,
  claimAuditDetail,
  CLAIM_AUDIT_NOTICE
} from "@cosmora/contracts/research-evidence";

const source = (url: string, text: string, status = "read") => ({
  url,
  status,
  passages: [text]
});
const citation = (source_id: string, excerpt_id = "E1") => ({ source_id, excerpt_id });

it("counts distinct saved references without treating copied evidence as independent", () => {
  const quote = "Годовой тариф Alpha составляет 50 рублей за подписку.";
  const rows = auditResearchClaims(
    [
      source("https://a.example.org", quote),
      source("https://b.example.org", quote),
      source("https://c.example.org", quote, "duplicate")
    ],
    {
      summary: [
        {
          text: quote,
          citations: [
            citation("S1"),
            citation("S1"),
            citation("S2"),
            citation("S3"),
            citation("S8")
          ]
        }
      ],
      disagreements: []
    }
  );
  expect(rows[0]).toMatchObject({
    id: "C1",
    references: ["S1:E1", "S2:E1"],
    sourceCount: 2,
    groupCount: 1,
    unavailable: 2,
    repeated: 1,
    conflictCount: 0
  });
  expect(rows[0]?.matched).toBe(rows[0]?.total);
  expect(CLAIM_AUDIT_NOTICE).toContain("не подтверждают истинность");
});

it("flags a matching numeric conflict even when the other source was not cited", () => {
  const quote = "Годовой тариф Alpha составляет 50 рублей за подписку.";
  const rows = auditResearchClaims(
    [
      source("https://a.example.org", quote),
      source("https://b.example.org", quote.replace("50", "70")),
      source("https://c.example.org", quote.replace("рублей", "евро")),
      source("https://d.example.org", quote.replace("Годовой", "Месячный"))
    ],
    {
      summary: [{ text: quote, citations: [citation("S1")] }],
      disagreements: [{ text: "Разные данные", citations: [citation("S1"), citation("S2")] }]
    }
  );
  expect(rows[0]?.conflicts).toEqual([{ cited: "S1:E1", other: "S2:E1" }]);
  expect(rows[1]).toMatchObject({ id: "D1", conflictCount: 1 });
  expect(claimAuditDetail(rows[0]!)).toContain("числовых расхождений: 1");
});

it("keeps unavailable legacy references visible and does not invent lexical matches", () => {
  const rows = auditResearchClaims(
    [source("https://a.example.org", "История науки и техники в разных странах.")],
    {
      summary: [
        { text: "Абсолютная цена", citations: [citation("S1", "E2")] },
        { text: "Космическая обсерватория", citations: [citation("S1")] }
      ],
      disagreements: []
    }
  );
  expect(rows[0]).toMatchObject({ references: [], unavailable: 1, matched: 0 });
  expect(rows[1]).toMatchObject({ references: ["S1:E1"], matched: 0 });
});

it("exports audit and valid internal anchors only for Deep Research, escaping claim text", () => {
  const quote = "Годовой тариф Alpha составляет 50 рублей за подписку.";
  const run: ResearchRun = {
    id: "run",
    owner_id: "owner",
    actor_id: "owner",
    project_id: "project",
    question: "Годовой тариф Alpha",
    search_mode: "deep_research",
    status: "completed",
    stage: "done",
    candidates: [],
    next_index: 2,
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
      summary: [{ text: "<script>unsafe</script>", citations: [citation("S1")] }],
      disagreements: [],
      gaps: []
    },
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z"
  };
  const md = researchMarkdown(run);
  const html = researchHtml(run);
  expect(md).toContain("## Аудит выводов и свидетельств");
  expect(md).toContain("[S2:E1](#excerpt-S2-E1)");
  expect(html).toContain('href="#excerpt-S2-E1"');
  expect(html).not.toContain("<script>unsafe</script>");
  expect(researchMarkdown({ ...run, search_mode: "search" })).not.toContain(
    "## Аудит выводов и свидетельств"
  );
  expect(researchHtml({ ...run, search_mode: "deep_search" })).not.toContain(
    "<h2>Аудит выводов и свидетельств</h2>"
  );
});
