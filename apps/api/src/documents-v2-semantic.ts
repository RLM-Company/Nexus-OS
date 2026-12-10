import type { ContextMemoryEncoder } from "@cosmora/contracts";
import type { ReviewContext } from "@cosmora/core";

export type DocumentSemanticRanker = Pick<ContextMemoryEncoder, "rank" | "drain">;
/** Ephemeral local inference only: no vector store, network or owner-wide cache. */
export async function resolveDocumentSemanticContext(
  context: ReviewContext,
  ranker: DocumentSemanticRanker | undefined,
  signal: AbortSignal
): Promise<ReviewContext> {
  signal.throwIfAborted();
  const candidates = context.semantic_candidates;
  if (!candidates) return context;
  const fallback = () => {
    if (!context.evidence.length) throw Error("GENERATION_SEMANTIC_UNAVAILABLE");
    return context;
  };
  if (!ranker) return fallback();
  let scores: number[];
  try {
    const result = await ranker.rank(
      context.brief,
      candidates.map((item) => item.anchor.quote),
      signal
    );
    signal.throwIfAborted();
    if (
      result.scores.length !== candidates.length ||
      result.scores.some((score) => !Number.isFinite(score) || score < -1 || score > 1)
    )
      throw Error("SEMANTIC_RESULT");
    scores = result.scores;
  } catch {
    signal.throwIfAborted();
    return fallback();
  }
  const evidence = candidates
    .map((item, index) => ({ item, index, score: scores[index]! }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 12)
    .map((row) => row.item);
  const coverage = context.coverage.map((range) => ({
    ...range,
    pages: range.pages.map((page) => ({
      ...page,
      supplied_fragments: evidence.filter(
        (item) => item.anchor.source_id === range.source_id && item.anchor.page === page.page
      ).length
    }))
  }));
  return {
    ...context,
    evidence,
    coverage,
    retrieval: {
      method: "semantic_local",
      scanned_fragments: context.retrieval?.scanned_fragments ?? 0,
      selected_fragments: evidence.length,
      candidates: candidates.length
    }
  };
}
