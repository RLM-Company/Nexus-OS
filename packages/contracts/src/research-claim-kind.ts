type Claim = { text: string; citations: readonly { source_id: string; excerpt_id: string }[] };
type Source = { url: string; status: string; passages: readonly string[] };

const normalized = (text: string) => text.normalize("NFC").trim().replace(/\s+/gu, " ");
const numbers = (text: string) => [...text.matchAll(/\d+(?:[.,]\d+)*/gu)].map(([value]) => value);

export const RESEARCH_CLAIM_LABELS = {
  source_statement: "Дословно в источнике",
  inference: "Вывод модели",
  disagreement: "Противоречие",
  unconfirmed: "Не подтверждено выдержками"
} as const;

/** A structural check over the exact stored passages. Quoting an assertion doesn't establish its truth. */
export function researchClaimKind(
  claim: Claim,
  sources: readonly Source[],
  disagreement = false
): keyof typeof RESEARCH_CLAIM_LABELS {
  const cited = claim.citations.flatMap(({ source_id, excerpt_id }) => {
    if (!/^S[1-9]\d*$/u.test(source_id) || !/^E[1-9]\d*$/u.test(excerpt_id)) return [];
    const source = sources[Number(source_id.slice(1)) - 1];
    const passage = source?.passages[Number(excerpt_id.slice(1)) - 1];
    return source?.status === "read" && passage
      ? [{ url: source.url, passage: normalized(passage) }]
      : [];
  });
  const text = normalized(claim.text);
  const supportedNumbers = new Set(cited.flatMap(({ passage }) => numbers(passage)));
  if (
    !text ||
    !cited.length ||
    cited.length !== claim.citations.length ||
    numbers(text).some((value) => !supportedNumbers.has(value))
  )
    return "unconfirmed";
  if (disagreement)
    return new Set(cited.map(({ url }) => url)).size > 1 ? "disagreement" : "unconfirmed";
  if (cited.some(({ passage }) => passage === text)) return "source_statement";
  return "inference";
}
