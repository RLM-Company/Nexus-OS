/** Optional numeric charts. Evidence membership and literal matching are not proof of truth. */
export type ResearchVisualPoint = {
  label: string;
  value: number;
  quote: string;
  source_id: string;
  excerpt_id: string;
};
export type ResearchVisual = {
  title: string;
  unit: string;
  points: ResearchVisualPoint[];
};
type Evidence = { source_id: string; excerpt_id: string; excerpt: string };

const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const plain = (value: unknown, limit: number): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= limit &&
  !/https?:\/\/|www\.|[<>]/iu.test(value) &&
  !Array.from(value).some((character) => character.charCodeAt(0) < 32);
const keys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));

/**
 * Never interpret a model-provided value as an established fact.
 * Accept a chart only when every point has an exact labelled quote and the
 * explicit number plus the same literal unit appears in that quote. No
 * inferred unit conversions, percentages, aggregation or digit substrings.
 */
export function parseResearchVisuals(
  raw: unknown,
  evidence: readonly Evidence[]
): ResearchVisual[] {
  if (!Array.isArray(raw) || raw.length > 3) return [];
  const byId = new Map(
    evidence.map((item) => [item.source_id + ":" + item.excerpt_id, item.excerpt])
  );
  const result: ResearchVisual[] = [];
  for (const chart of raw as unknown[]) {
    if (
      !record(chart) ||
      !keys(chart, ["title", "unit", "points"]) ||
      !plain(chart.title, 120) ||
      !plain(chart.unit, 30) ||
      !Array.isArray(chart.points) ||
      chart.points.length < 2 ||
      chart.points.length > 8
    )
      continue;
    const points: ResearchVisualPoint[] = [];
    const seen = new Set<string>();
    for (const p of chart.points as unknown[]) {
      if (
        !record(p) ||
        !keys(p, ["label", "value", "quote", "source_id", "excerpt_id"]) ||
        !plain(p.label, 80) ||
        !plain(p.quote, 350) ||
        typeof p.value !== "number" ||
        !Number.isFinite(p.value) ||
        Math.abs(p.value) > 1e12 ||
        typeof p.source_id !== "string" ||
        typeof p.excerpt_id !== "string"
      )
        break;
      const excerpt = byId.get(p.source_id + ":" + p.excerpt_id);
      if (
        !excerpt?.includes(p.quote) ||
        !p.quote.includes(p.label) ||
        /(?<!\p{L})(?:не|никогда|кроме|без|not|except|never)(?!\p{L})/iu.test(p.quote)
      )
        break;
      const unit = chart.unit.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, "\\$&");
      // Deliberately require one explicit number with the literal unit.
      // Thousands separators are spaces; comma or dot is the decimal separator.
      const pattern = new RegExp(
        "(?<![\\p{L}\\p{N}.,+−-])([+−-]?\\d+(?:[ \\u00a0\\u202f]\\d{3})*(?:[.,]\\d+)?)\\s*" +
          unit +
          "(?![\\p{L}\\p{N}])",
        "gu"
      );
      const matches = [...p.quote.matchAll(pattern)];
      const numeric =
        matches.length === 1
          ? Number(
              matches[0]![1]!
                .replace(/[ \u00a0\u202f]/g, "")
                .replace(",", ".")
                .replace("−", "-")
            )
          : NaN;
      const identity = p.source_id + ":" + p.excerpt_id + ":" + p.label;
      if (numeric !== p.value || seen.has(identity)) break;
      seen.add(identity);
      points.push({
        label: p.label,
        value: p.value,
        quote: p.quote,
        source_id: p.source_id,
        excerpt_id: p.excerpt_id
      });
    }
    if (
      points.length === chart.points.length &&
      new Set(points.map((p) => p.label)).size === points.length
    )
      result.push({ title: chart.title, unit: chart.unit, points });
  }
  return result;
}
