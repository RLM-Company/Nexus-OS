/** Pure lexical evidence tools shared by server and browser. Not a truth or independence classifier. */
const stop = new Set([
  "what",
  "which",
  "where",
  "when",
  "about",
  "with",
  "from",
  "the",
  "and",
  "for",
  "how",
  "why",
  "research",
  "find",
  "compare",
  "какой",
  "какая",
  "какие",
  "каких",
  "почему",
  "когда",
  "где",
  "как",
  "что",
  "для",
  "или",
  "найди",
  "сравни",
  "расскажи",
  "исследуй",
  "пожалуйста",
  "исследование",
  "информация"
]);
export function evidenceTerms(text: string): string[] {
  return [
    ...new Set(
      (
        text
          .normalize("NFC")
          .toLowerCase()
          .replaceAll("ё", "е")
          .match(/[\p{L}\p{N}]+/gu) ?? []
      ).filter((word) => (word.length >= 3 || /^\d+$/u.test(word)) && !stop.has(word))
    )
  ].slice(0, 30);
}
function matched(term: string, tokens: readonly string[]): boolean {
  return tokens.some(
    (word) =>
      word === term ||
      (term.length >= 6 &&
        word.length >= 6 &&
        !/\p{N}/u.test(term + word) &&
        term.slice(0, 5) === word.slice(0, 5))
  );
}
export type EvidenceAspect = { label: string; terms: string[] };
export function evidenceAspects(question: string, plan?: readonly string[]): EvidenceAspect[] {
  const parts = plan?.length ? plan : question.split(/[?!;,\n]+/u);
  const seen = new Set<string>(),
    result: EvidenceAspect[] = [];
  for (const raw of parts) {
    const label = raw.trim().slice(0, 240).toWellFormed(),
      terms = evidenceTerms(raw),
      key = terms.join(" ");
    if (!terms.length || seen.has(key)) continue;
    seen.add(key);
    result.push({ label, terms });
    if (result.length >= 10) break;
  }
  return result;
}
const matches = (terms: readonly string[], tokens: readonly string[]) =>
  terms.filter((term) => matched(term, tokens));
type Window = { start: number; end: number; text: string; tokens: string[] };
/** Exact substrings of the saved page text. Overlapping windows capture relevant material late in paragraphs. */
export function createEvidenceSelector(
  question: string,
  plan?: readonly string[]
): (text: string) => string[] {
  const aspects = evidenceAspects(question, plan),
    all = [...new Set([...evidenceTerms(question), ...aspects.flatMap((a) => a.terms)])].slice(
      0,
      100
    );
  return (text) => {
    const candidates: Window[] = [];
    const bounded = text.slice(0, 12000);
    for (const paragraph of bounded.matchAll(/[^\n]+/gu)) {
      const raw = paragraph[0],
        offset = paragraph.index;
      if (raw.trim().length < 30) continue;
      for (let pos = 0; pos < raw.length; pos += 230) {
        let start = pos,
          end = Math.min(raw.length, pos + 460);
        if (start > 0) {
          const space = raw.indexOf(" ", start);
          if (space >= start && space < start + 45) start = space + 1;
        }
        if (end < raw.length) {
          const space = raw.lastIndexOf(" ", end);
          if (space > start + 230 && space > end - 45) end = space;
        }
        if (start > 0 && raw.charCodeAt(start) >= 0xdc00 && raw.charCodeAt(start) <= 0xdfff)
          start++;
        if (end < raw.length && raw.charCodeAt(end) >= 0xdc00 && raw.charCodeAt(end) <= 0xdfff)
          end--;
        const segment = raw.slice(start, end).trim();
        if (segment.length >= 30)
          candidates.push({
            start: offset + start,
            end: offset + end,
            text: segment,
            tokens: evidenceTerms(segment)
          });
        if (end === raw.length) break;
      }
    }
    const selected: Window[] = [],
      covered = new Set<number>(),
      seen = new Set<string>();
    for (let i = 0; i < 3; i++) {
      let best: Window | undefined,
        bestScore = 0;
      for (const window of candidates) {
        if (
          seen.has(window.text) ||
          selected.some((old) => Math.max(old.start, window.start) < Math.min(old.end, window.end))
        )
          continue;
        const hits = matches(all, window.tokens).length;
        if (!hits && all.length) continue;
        const novelty = aspects.reduce(
          (sum, aspect, index) =>
            sum +
            (!covered.has(index) &&
            matches(aspect.terms, window.tokens).length >= Math.min(2, aspect.terms.length)
              ? 4
              : 0),
          0
        );
        const score = hits * 2 + novelty + (all.length ? 0 : 1);
        if (score > bestScore) {
          best = window;
          bestScore = score;
        }
      }
      if (!best) break;
      selected.push(best);
      seen.add(best.text);
      aspects.forEach((aspect, index) => {
        if (matches(aspect.terms, best.tokens).length >= Math.min(2, aspect.terms.length))
          covered.add(index);
      });
    }
    return selected.map((window) => window.text);
  };
}
export type CoverageSource = { url: string; status: string; passages: readonly string[] };
export type CoverageRow = {
  label: string;
  matched: number;
  total: number;
  state: "none" | "partial" | "lexical_match";
  references: { sourceId: string; excerptId: string; matched: number }[];
};
export function researchCoverage(run: {
  question: string;
  planned_queries?: readonly string[];
  sources: readonly CoverageSource[];
}): CoverageRow[] {
  const aspects = evidenceAspects(run.question, run.planned_queries);
  const excerpts = run.sources.flatMap((source, index) =>
    source.status === "read"
      ? source.passages.map((passage, i) => ({
          sourceId: "S" + (index + 1),
          excerptId: "E" + (i + 1),
          tokens: evidenceTerms(passage)
        }))
      : []
  );
  return aspects.map((aspect) => {
    const references = excerpts
      .map((e) => ({
        sourceId: e.sourceId,
        excerptId: e.excerptId,
        matched: matches(aspect.terms, e.tokens).length
      }))
      .filter((e) => e.matched > 0)
      .sort((a, b) => b.matched - a.matched);
    const best = references[0]?.matched ?? 0;
    return {
      label: aspect.label,
      matched: best,
      total: aspect.terms.length,
      state: best === 0 ? "none" : best === aspect.terms.length ? "lexical_match" : "partial",
      references: references.slice(0, 12)
    };
  });
}
export const COVERAGE_LABELS = {
  none: "Совпадений нет",
  partial: "Частичное совпадение",
  lexical_match: "Все термины в одной выдержке"
} as const;

export type ReviewSource = CoverageSource & {
  content_digest?: string;
  reused_from_run_id?: string;
  origin?: { role: "primary" | "independent"; note: string } | undefined;
};
export type SourceReview = {
  id: string;
  host: string;
  transport: "https" | "http" | "unknown";
  snapshot: boolean;
  reused: boolean;
  ownerRole: "primary" | "independent" | null;
  excerptCount: number;
  group: string;
};
export type SimilarEvidence = {
  left: string;
  right: string;
  kind: "same_snapshot" | "same_excerpt" | "similar_excerpt";
  similarity: number;
};
export type NumericDifference = {
  left: string;
  right: string;
  leftQuote: string;
  rightQuote: string;
  leftValue: string;
  rightValue: string;
  unit: string;
};
export type ResearchSourceReview = {
  sources: SourceReview[];
  hostCount: number;
  groupCount: number;
  similar: SimilarEvidence[];
  differences: NumericDifference[];
  similarCount: number;
  differenceCount: number;
};
const exactText = (text: string) =>
  text.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
const shingles = (text: string) => {
  const words = exactText(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.slice(0, -2).map((_, i) => words.slice(i, i + 3).join(" ")));
};
function similarity(a: Set<string>, b: Set<string>) {
  if (a.size < 5 || b.size < 5) return 0;
  let common = 0;
  for (const term of a) if (b.has(term)) common++;
  return common / (a.size + b.size - common);
}
function hostOf(raw: string) {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/\.$/u, "");
  } catch {
    return "";
  }
}
function protocolOf(raw: string): SourceReview["transport"] {
  try {
    const p = new URL(raw).protocol;
    return p === "https:" ? "https" : p === "http:" ? "http" : "unknown";
  } catch {
    return "unknown";
  }
}
/** One explicit number + same unit + same surrounding statement; never infer equivalence of different wording or units. */
function numericTemplate(quote: string) {
  const clean = exactText(quote);
  const hits = [
    ...clean.matchAll(
      /(?<![\p{L}\p{N}.,+-])(-?\d+(?:[.,]\d+)?)\s*(%|рублей|рубля|рубль|руб\.|₽|usd|eur|долларов|евро|кг|гб|мб|км|часов|дней)(?![\p{L}\p{N}])/gu
    )
  ];
  if (hits.length !== 1) return null;
  const hit = hits[0]!,
    before = clean.slice(0, hit.index),
    after = clean.slice(hit.index + hit[0].length);
  // Other numbers may denote dates, ranges, denominators or different conditions. Do not compare.
  if (/\p{N}/u.test(before + after) || evidenceTerms(before + after).length < 3) return null;
  const value = Number(hit[1]!.replace(",", "."));
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return null;
  return { key: before + "{value}" + hit[2] + after, value, raw: hit[1]!, unit: hit[2]! };
}
/** A conservative review of saved evidence, not a publisher reputation rating or fact check. */
export function reviewResearchSources(input: readonly ReviewSource[]): ResearchSourceReview {
  const read = input
    .slice(0, 30)
    .flatMap((source, index) =>
      source.status === "read"
        ? [
            {
              source,
              id: "S" + (index + 1),
              host: hostOf(source.url),
              excerpts: source.passages
                .slice(0, 3)
                .map((text, i) => ({
                  text,
                  id: "S" + (index + 1) + ":E" + (i + 1),
                  normalized: exactText(text),
                  shingles: shingles(text),
                  numeric: numericTemplate(text)
                }))
            }
          ]
        : []
    );
  const parents = read.map((_, i) => i);
  const root = (i: number): number => {
    while (parents[i] !== i) i = parents[i]!;
    return i;
  };
  const union = (a: number, b: number) => {
    const x = root(a),
      y = root(b);
    if (x !== y) parents[Math.max(x, y)] = Math.min(x, y);
  };
  const similar: SimilarEvidence[] = [],
    differences: NumericDifference[] = [];
  let similarCount = 0,
    differenceCount = 0;
  for (let i = 0; i < read.length; i++)
    for (let j = i + 1; j < read.length; j++) {
      const a = read[i]!,
        b = read[j]!;
      if (a.host && a.host === b.host) union(i, j);
      let relation: SimilarEvidence | undefined;
      if (a.source.content_digest && a.source.content_digest === b.source.content_digest) {
        relation = { left: a.id, right: b.id, kind: "same_snapshot", similarity: 1 };
      } else {
        for (const x of a.excerpts)
          for (const y of b.excerpts) {
            const same = x.normalized.length >= 30 && x.normalized === y.normalized;
            const score = same ? 1 : similarity(x.shingles, y.shingles);
            if (score >= 0.8 && (!relation || score > relation.similarity))
              relation = {
                left: x.id,
                right: y.id,
                kind: same ? "same_excerpt" : "similar_excerpt",
                similarity: score
              };
          }
      }
      if (relation) {
        union(i, j);
        similarCount++;
        if (similar.length < 30) similar.push(relation);
      }
      // Keep distinct numerical statements visible even if the texts look alike.
      for (const x of a.excerpts)
        for (const y of b.excerpts) {
          if (
            x.numeric &&
            y.numeric &&
            x.numeric.key === y.numeric.key &&
            x.numeric.value !== y.numeric.value
          ) {
            differenceCount++;
            if (differences.length < 30)
              differences.push({
                left: x.id,
                right: y.id,
                leftQuote: x.text,
                rightQuote: y.text,
                leftValue: x.numeric.raw,
                rightValue: y.numeric.raw,
                unit: x.numeric.unit
              });
          }
        }
    }
  const sources = read.map(({ source, id, host, excerpts }, i): SourceReview => ({
    id,
    host,
    transport: protocolOf(source.url),
    snapshot: !!source.content_digest,
    reused: !!source.reused_from_run_id,
    ownerRole: source.origin?.role ?? null,
    excerptCount: excerpts.length,
    group: "G" + (root(i) + 1)
  }));
  return {
    sources,
    hostCount: new Set(sources.map((s) => s.host).filter(Boolean)).size,
    groupCount: new Set(sources.map((s) => s.group)).size,
    similar,
    differences,
    similarCount,
    differenceCount
  };
}
export function sourceReviewLines(review: ResearchSourceReview): string[] {
  return [
    "Прочитано: " +
      review.sources.length +
      "; разных хостов: " +
      review.hostCount +
      "; условных групп сходства: " +
      review.groupCount +
      ".",
    ...review.sources.map(
      (s) =>
        s.id +
        " · " +
        s.host +
        " · " +
        s.transport +
        " · " +
        s.group +
        " · выдержек: " +
        s.excerptCount +
        (s.snapshot ? " · дайджест сохранён" : " · без дайджеста") +
        (s.reused ? " · повторно использован" : "") +
        (s.ownerRole
          ? " · отметка владельца: " + (s.ownerRole === "primary" ? "первичный" : "независимый")
          : "")
    ),
    ...review.similar.map(
      (pair) =>
        pair.left +
        " / " +
        pair.right +
        " — " +
        (pair.kind === "same_snapshot"
          ? "одинаковый дайджест"
          : pair.kind === "same_excerpt"
            ? "одинаковая выдержка"
            : "сходство выдержек " + Math.round(pair.similarity * 100) + "%")
    ),
    ...review.differences.map(
      (pair) =>
        pair.left +
        " / " +
        pair.right +
        " — возможное числовое расхождение: " +
        pair.leftValue +
        " и " +
        pair.rightValue +
        " " +
        pair.unit +
        ". Сверьте контекст."
    ),
    "Показано пар сходства: " +
      review.similar.length +
      " из " +
      review.similarCount +
      "; числовых расхождений: " +
      review.differences.length +
      " из " +
      review.differenceCount +
      ". Группы, HTTPS и отметки владельца не доказывают достоверность или независимость. Отсутствие сигнала не доказывает согласие."
  ];
}
