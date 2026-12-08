import type { ResearchRun } from "@cosmora/core";
import { RESEARCH_CLAIM_LABELS, researchClaimKind } from "@cosmora/contracts";
import type { ResearchSourceSnapshot } from "./research-comparison";
import type { VisualView, VisualLeaf } from "../visual-response-schema";

type Report = Pick<ResearchRun, "activity" | "answer" | "next_index" | "attempts"> & {
  candidates: readonly { url: string }[];
  sources: readonly ResearchSourceSnapshot[];
  discovery_count?: number | undefined;
  search_queries?: readonly string[] | undefined;
};
const statuses: Record<ResearchSourceSnapshot["status"], string> = {
  read: "Прочитано",
  duplicate: "Дубликаты",
  robots_denied: "robots.txt",
  network_denied: "Сетевая защита",
  unavailable: "Недоступно"
};

/** Compute visual facts only from the saved report; never ask an LLM to invent a chart. */
export function researchVisualSummary(report: Report): VisualView {
  const sources = report.sources;
  const read = sources.filter((source) => source.status === "read");
  const excerpts = read.reduce((sum, source) => sum + source.passages.length, 0);
  const counts = Object.entries(statuses)
    .map(([status, label]) => ({
      label,
      count: sources.filter((source) => source.status === status).length
    }))
    .filter((item) => item.count > 0);
  const unchecked = Math.max(0, report.candidates.length - report.next_index);
  if (unchecked) counts.push({ label: "Не проверено", count: unchecked });
  const blocks: VisualLeaf[] = [
    {
      type: "metrics",
      title: "Охват исследования",
      items: [
        { label: "Адресов в плане", value: String(report.candidates.length) },
        { label: "Проверено", value: String(report.next_index) },
        { label: "Прочитано", value: String(read.length) },
        { label: "Выдержек", value: String(excerpts) },
        { label: "Попыток", value: String(report.attempts) }
      ]
    }
  ];
  if (counts.length)
    blocks.push({
      type: "chart",
      kind: "pie",
      title: "Результаты проверки адресов",
      labels: counts.map((item) => item.label),
      series: [{ label: "Адреса", values: counts.map((item) => item.count) }]
    });
  const a = report.activity;
  if (a)
    blocks.push({
      type: "chart",
      kind: "bar",
      title: "Зафиксированные операции",
      labels: ["Поиски", "Попытки чтения", "Повторно использовано", "Вызовы модели"],
      series: [
        { label: "Операции", values: [a.searches, a.read_attempts, a.reused, a.model_dispatches] }
      ]
    });
  if (report.answer) {
    const kinds = Object.keys(RESEARCH_CLAIM_LABELS) as Array<keyof typeof RESEARCH_CLAIM_LABELS>;
    const all = [
      ...report.answer.summary.map((claim) => researchClaimKind(claim, sources)),
      ...report.answer.disagreements.map((claim) => researchClaimKind(claim, sources, true))
    ];
    const values = kinds.map((kind) => all.filter((value) => value === kind).length);
    if (all.length)
      blocks.push({
        type: "chart",
        kind: "bar",
        title: "Типы утверждений (не оценка истинности)",
        labels: kinds.map((kind) => RESEARCH_CLAIM_LABELS[kind]),
        series: [{ label: "Утверждения", values }]
      });
  }
  if (read.length)
    blocks.push({
      type: "table",
      title: "Прочитанные источники и выдержки",
      columns: ["Источник", "Выдержки", "Ссылки на выдержки"],
      rows: read.slice(0, 100).map((source) => {
        const index = sources.indexOf(source) + 1;
        const citations = report.answer
          ? [...report.answer.summary, ...report.answer.disagreements].flatMap(
              (claim) => claim.citations
            )
          : [];
        const cited = new Set(
          citations
            .filter(
              (citation) =>
                citation.source_id === "S" + index &&
                /^E[1-9]\d*$/.test(citation.excerpt_id) &&
                Number(citation.excerpt_id.slice(1)) <= source.passages.length
            )
            .map((citation) => citation.excerpt_id)
        );
        return [
          "S" + index + " · " + source.title.slice(0, 180),
          source.passages.length,
          cited.size
        ];
      })
    });
  if (report.search_queries?.length)
    blocks.push({
      type: "table",
      title: "Выполненные запросы",
      columns: ["№", "Запрос"],
      rows: report.search_queries.slice(0, 100).map((query, i) => [i + 1, query.slice(0, 240)])
    });
  return { type: "dashboard", title: "Аналитика отчёта", blocks: blocks.slice(0, 6) };
}
