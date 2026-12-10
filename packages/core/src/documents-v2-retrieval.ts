import { textBoundary } from "./documents-v2-formatting.js";

const stop = new Set("что как где когда почему какой какая какие это этот эта для или про над под при без через весь все его её их есть был была были быть будет можно нужно также между более менее который которые которая которых чем при этом the and are was were with from that this have has what which where about for into".split(" "));
/** Local keyword retrieval, not embeddings. Preserve exact original offsets. */
export function documentRetrievalTerms(query: string): string[] {
  if (!query.isWellFormed() || query.length > 3000 || query.includes(String.fromCharCode(0)))
    throw Error("DOCUMENT_GENERATION_REVIEW_QUERY");
  const terms = [...new Set((query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(term => term.length >= 2 && !stop.has(term)))].slice(0, 24);
  if (!terms.length) throw Error("DOCUMENT_GENERATION_REVIEW_QUERY");
  return terms;
}
export function rankDocumentFragment(text: string, terms: string[]) {
  // Token boundaries avoid substring hits such as "art" inside "part".
  // A shared 5-letter prefix is a deliberately conservative inflection heuristic.
  let score = 0, first = -1;
  const matched = new Map<string, number>();
  for (const token of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = token[0].toLowerCase();
    for (const term of terms) {
      const weight = word === term ? 4 : term.length >= 5 && word.length >= 5 &&
        /^\p{L}+$/u.test(term) && /^\p{L}+$/u.test(word) && word.slice(0,5) === term.slice(0,5) ? 1 : 0;
      if (!weight) continue;
      if (first < 0) first = token.index;
      matched.set(term, Math.max(matched.get(term) ?? 0, weight));
    }
  }
  for (const weight of matched.values()) score += weight;
  if (!score) return null;
  let start = Math.max(0, first - 350);
  let end = Math.min(text.length, start + 1200);
  if (!textBoundary(text,start)) start--;
  if (!textBoundary(text,end)) end--;
  return { score: score + matched.size * 3, start, end };
}
export function retainRankedDocumentCandidate<T extends { score: number; order: number }>(items: T[], candidate: T, limit: number) {
  items.push(candidate);
  items.sort((a,b)=>b.score-a.score || a.order-b.order);
  if (items.length > limit) items.pop();
}
