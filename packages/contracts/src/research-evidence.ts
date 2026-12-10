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
