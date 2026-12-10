import {
  researchProfile,
  type ResearchSearchMode,
  type ResearchCandidate,
  type ResearchRun
} from "@cosmora/core";

const ignored = new Set([
  "what",
  "which",
  "when",
  "where",
  "about",
  "with",
  "from",
  "какие",
  "какой",
  "какая",
  "почему",
  "когда",
  "сколько",
  "расскажи",
  "найди",
  "сравни",
  "пожалуйста"
]);

function terms(text: string): string[] {
  return [
    ...new Set(
      (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((word) => !ignored.has(word))
    )
  ];
}

export function normalizeSearchQuery(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= 240) return clean;
  const cut = clean.slice(0, 240);
  return cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : 240);
}

/**
 * Deterministic first-stage planner. Only the user's question supplies query text:
 * pages are untrusted and may influence coverage scores, never inject query terms.
 * Coverage is lexical, not a proof of factual completeness.
 */
export function nextResearchQuery(
  run: Pick<ResearchRun, "question" | "search_queries" | "sources" | "planned_queries">
): string | undefined {
  const attempted = new Set((run.search_queries ?? []).map((query) => query.toLowerCase()));
  if (run.planned_queries?.length)
    return run.planned_queries.find((query) => !attempted.has(query.toLowerCase()));
  const first = normalizeSearchQuery(run.question);
  if (!attempted.has(first.toLowerCase())) return first || undefined;

  const words = terms(run.question).slice(0, 30);
  const evidence = run.sources
    .filter((source) => source.status === "read")
    .flatMap((source) => source.passages)
    .join(" ")
    .toLowerCase();
  const missing = words.filter((word) => word !== words[0] && !evidence.includes(word));
  const anchor = words[0] ?? "";
  const variants = [
    ...missing.map((word) => [anchor, word].filter(Boolean).join(" ")),
    ...run.question.split(/[?!;,\n]+/u).map(normalizeSearchQuery),
    ...words.slice(1).map((word) => [anchor, word].join(" ")),
    words.join(" ")
  ];
  for (const variant of variants) {
    const query = normalizeSearchQuery(variant);
    if (query.length >= 3 && !attempted.has(query.toLowerCase())) return query;
  }
}

/** Rank new results by query relevance, with deterministic host diversification. */
export function rankResearchCandidates(
  items: readonly ResearchCandidate[],
  question: string,
  previous: readonly ResearchCandidate[] = []
): ResearchCandidate[] {
  const words = terms(question).slice(0, 30);
  const hosts = new Map<string, number>();
  for (const item of previous) {
    const host = new URL(item.url).hostname;
    hosts.set(host, (hosts.get(host) ?? 0) + 1);
  }
  const remaining = items.map((item, index) => {
    const title = item.title.toLowerCase();
    const snippet = item.snippet.toLowerCase();
    const relevance = words.reduce(
      (score, word) => score + (title.includes(word) ? 2 : 0) + (snippet.includes(word) ? 1 : 0),
      0
    );
    return { item, index, relevance, host: new URL(item.url).hostname };
  });
  const result: ResearchCandidate[] = [];
  while (remaining.length) {
    remaining.sort(
      (a, b) =>
        b.relevance - (hosts.get(b.host) ?? 0) * 2 - (a.relevance - (hosts.get(a.host) ?? 0) * 2) ||
        a.index - b.index
    );
    const chosen = remaining.shift()!;
    result.push(chosen.item);
    hosts.set(chosen.host, (hosts.get(chosen.host) ?? 0) + 1);
  }
  return result;
}

/** Normalize only whitespace; never truncate or silently drop a user-approved query. */
export function validateResearchPlan(
  value: unknown,
  mode?: ResearchSearchMode
): string[] | undefined {
  if (value === undefined) return undefined;
  if (
    !mode ||
    mode === "search" ||
    !Array.isArray(value) ||
    !value.length ||
    value.length > researchProfile(mode).maxQueries
  )
    throw Error("RESEARCH_PLAN_INVALID");
  const queries: string[] = [],
    seen = new Set<string>();
  for (const item of value as unknown[]) {
    if (
      typeof item !== "string" ||
      !item.isWellFormed() ||
      item.length > 240 ||
      [...item].some((ch) => ch.charCodeAt(0) < 32 && ch !== "\t")
    )
      throw Error("RESEARCH_PLAN_INVALID");
    const query = item.trim().replace(/\s+/gu, " "),
      key = query.toLowerCase();
    if (query.length < 3 || seen.has(key)) throw Error("RESEARCH_PLAN_INVALID");
    seen.add(key);
    queries.push(query);
  }
  return queries;
}
