import type { ResearchClaim } from "@cosmora/core";
import type { ResearchSourceSnapshot, SavedResearch } from "./research-comparison";

type ReportClaim = ResearchClaim & { disputed: boolean };

function claims(report: SavedResearch): ReportClaim[] {
  return [
    ...(report.answer?.summary ?? []).map((claim) => ({ ...claim, disputed: false })),
    ...(report.answer?.disagreements ?? []).map((claim) => ({ ...claim, disputed: true }))
  ];
}

function evidence(claim: ReportClaim, sources: ResearchSourceSnapshot[]) {
  return claim.citations.flatMap(({ source_id, excerpt_id }) => {
    const source = sources[Number(source_id.slice(1)) - 1];
    const quote = source?.passages[Number(excerpt_id.slice(1)) - 1];
    return source && quote
      ? [{ anchor: `${source.url}#${excerpt_id}`, url: source.url, quote }]
      : [];
  });
}

const normalized = (text: string) => text.trim().replace(/\s+/gu, " ").toLocaleLowerCase("ru");

export function compareClaims(before: SavedResearch, after: SavedResearch) {
  const previous = claims(before).map((claim) => ({
    claim,
    evidence: evidence(claim, before.sources)
  }));
  const current = claims(after).map((claim) => ({
    claim,
    evidence: evidence(claim, after.sources)
  }));
  type Entry = (typeof previous)[number];
  const sameText = (a: Entry, b: Entry) => normalized(a.claim.text) === normalized(b.claim.text);
  const sharesAnchor = (a: Entry, b: Entry) =>
    a.claim.disputed === b.claim.disputed &&
    a.evidence.some(({ anchor }) => b.evidence.some((entry) => entry.anchor === anchor));
  const matched = new Set<Entry>();
  const changes = previous.flatMap((old) => {
    const exact = current.filter((entry) => sameText(old, entry));
    const anchored = current.filter((entry) => sharesAnchor(old, entry));
    const candidate = anchored[0];
    // Shared excerpt positions are ambiguous. A unique match on either side is required.
    const next =
      exact.length === 1 && previous.filter((entry) => sameText(entry, exact[0]!)).length === 1
        ? exact[0]
        : !exact.length &&
            anchored.length === 1 &&
            candidate &&
            previous.filter((entry) => sharesAnchor(entry, candidate)).length === 1 &&
            !previous.some((entry) => sameText(entry, candidate))
          ? candidate
          : undefined;
    if (next) matched.add(next);
    const missing = old.evidence.filter(
      ({ url, quote }) =>
        !after.sources.some((source) => source.url === url && source.passages.includes(quote))
    );
    let label: string | null = null;
    if (next?.claim.disputed) {
      label = old.claim.disputed ? "Вывод остался спорным" : "Вывод стал спорным";
    } else if (next && !sameText(old, next)) {
      label = missing.length ? "Изменился вывод и его опора" : "Изменилась формулировка вывода";
    } else if (missing.length && missing.length === old.evidence.length) {
      label = "Вывод потерял опору";
    } else if (missing.length) {
      label = "Вывод потерял часть опоры";
    } else if (!next) {
      label = "Вывод отсутствует в новом отчёте";
    }
    return label ? [{ label, previous: old.claim, current: next?.claim }] : [];
  });
  return [
    ...changes,
    ...current
      .filter((entry) => !matched.has(entry))
      .map(({ claim }) => ({
        label: claim.disputed ? "Добавлен спорный вывод" : "Добавлен вывод",
        previous: undefined,
        current: claim
      }))
  ];
}
