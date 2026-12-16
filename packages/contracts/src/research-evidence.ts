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
  const read = input.slice(0, 30).flatMap((source, index) =>
    source.status === "read"
      ? [
          {
            source,
            id: "S" + (index + 1),
            host: hostOf(source.url),
            excerpts: source.passages.slice(0, 3).map((text, i) => ({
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

export type AuditedResearchClaim = {
  text: string;
  citations: readonly { source_id: string; excerpt_id: string }[];
};
export type ResearchClaimAudit = {
  id: string;
  text: string;
  references: string[];
  unavailable: number;
  repeated: number;
  sourceCount: number;
  groupCount: number;
  matched: number;
  total: number;
  conflicts: { cited: string; other: string }[];
  conflictCount: number;
};
export const CLAIM_AUDIT_NOTICE =
  "Существование ссылок, лексический охват и группы сходства не подтверждают истинность вывода или независимость источников. Числовые сигналы требуют проверки контекста.";

/** Inspect saved excerpts only. Never assign a truth probability or call a provider. */
export function auditResearchClaims(
  sources: readonly ReviewSource[],
  answer: {
    summary: readonly AuditedResearchClaim[];
    disagreements: readonly AuditedResearchClaim[];
  }
): ResearchClaimAudit[] {
  const groups = new Map(reviewResearchSources(sources).sources.map((s) => [s.id, s.group]));
  const excerpts = sources.slice(0, 30).flatMap((source, i) =>
    source.status === "read"
      ? source.passages.slice(0, 3).map((text, j) => ({
          source: "S" + (i + 1),
          ref: "S" + (i + 1) + ":E" + (j + 1),
          terms: evidenceTerms(text),
          numeric: numericTemplate(text)
        }))
      : []
  );
  const byRef = new Map(excerpts.map((excerpt) => [excerpt.ref, excerpt]));
  return [
    ...answer.summary.slice(0, 8).map((claim, i) => ({ claim, id: "C" + (i + 1) })),
    ...answer.disagreements.slice(0, 5).map((claim, i) => ({ claim, id: "D" + (i + 1) }))
  ].map(({ claim, id }) => {
    const seen = new Set<string>();
    const references: string[] = [];
    const citedSources = new Set<string>();
    const citedGroups = new Set<string>();
    const terms = evidenceTerms(claim.text);
    const conflicts: ResearchClaimAudit["conflicts"] = [];
    const conflictKeys = new Set<string>();
    let unavailable = 0,
      repeated = 0,
      best = 0;
    for (const citation of claim.citations) {
      const ref = citation.source_id + ":" + citation.excerpt_id;
      if (seen.has(ref)) {
        repeated++;
        continue;
      }
      seen.add(ref);
      const excerpt = byRef.get(ref);
      if (!excerpt) {
        unavailable++;
        continue;
      }
      references.push(ref);
      citedSources.add(excerpt.source);
      const group = groups.get(excerpt.source);
      if (group) citedGroups.add(group);
      best = Math.max(best, matches(terms, excerpt.terms).length);
      for (const other of excerpts) {
        if (
          excerpt.source === other.source ||
          !excerpt.numeric ||
          !other.numeric ||
          excerpt.numeric.key !== other.numeric.key ||
          excerpt.numeric.value === other.numeric.value
        )
          continue;
        const key = [ref, other.ref].sort().join("/");
        if (conflictKeys.has(key)) continue;
        conflictKeys.add(key);
        if (conflicts.length < 12) conflicts.push({ cited: ref, other: other.ref });
      }
    }
    return {
      id,
      text: claim.text,
      references,
      unavailable,
      repeated,
      sourceCount: citedSources.size,
      groupCount: citedGroups.size,
      matched: best,
      total: terms.length,
      conflicts,
      conflictCount: conflictKeys.size
    };
  });
}

export function claimAuditDetail(row: ResearchClaimAudit): string {
  return (
    "Выдержек: " +
    row.references.length +
    "; источников: " +
    row.sourceCount +
    "; групп сходства: " +
    row.groupCount +
    "; совпадение терминов в одной выдержке: " +
    row.matched +
    "/" +
    row.total +
    "; недоступных ссылок: " +
    row.unavailable +
    "; повторов: " +
    row.repeated +
    "; возможных числовых расхождений: " +
    row.conflictCount +
    "."
  );
}

export type StructuredReportInput = {
  question: string;
  status: string;
  sources: readonly ReviewSource[];
  candidates: readonly unknown[];
  next_index: number;
  planned_queries?: readonly string[] | undefined;
  search_queries?: readonly string[] | undefined;
  answer?:
    | {
        summary: readonly AuditedResearchClaim[];
        disagreements: readonly AuditedResearchClaim[];
        gaps: readonly string[];
        follow_up_questions?: readonly string[] | undefined;
      }
    | null
    | undefined;
};
export type StructuredReportItem = { text: string; references: string[] };
export type StructuredReportSection = {
  id: string;
  title: string;
  items: StructuredReportItem[];
};
export const STRUCTURED_REPORT_NOTICE =
  "Отчёт построен из сохранённых данных исследования. Наличие цитаты не гарантирует истинность вывода; лексический охват не равен полноте.";
const reportItem = (text: string, references: string[] = []): StructuredReportItem => ({
  text,
  references
});

/** A deterministic report outline for UI and exports, including incomplete runs. */
export function structuredResearchReport(run: StructuredReportInput): StructuredReportSection[] {
  const coverage = researchCoverage({
    question: run.question,
    sources: run.sources,
    ...(run.planned_queries ? { planned_queries: run.planned_queries } : {})
  });
  const review = reviewResearchSources(run.sources);
  const audits = run.answer ? auditResearchClaims(run.sources, run.answer) : [];
  const completed = run.status === "completed";
  const findings = audits.filter((row) => row.id.startsWith("C"));
  const disagreements = audits.filter((row) => row.id.startsWith("D"));
  const method = [
    reportItem("Выполнено поисковых запросов: " + (run.search_queries?.length ?? 0) + "."),
    reportItem("Проверено кандидатов: " + run.next_index + " из " + run.candidates.length + "."),
    reportItem(
      "Прочитано источников: " +
        review.sources.length +
        "; сохранено выдержек: " +
        review.sources.reduce((sum, source) => sum + source.excerptCount, 0) +
        "."
    ),
    reportItem(
      "Метод: отбор открытых страниц, буквальные выдержки, лексический охват и проверка ссылок; без независимой верификации фактов."
    )
  ];
  if (run.planned_queries?.length) {
    method.push(
      reportItem(
        "Выполнено пунктов плана: " +
          run.planned_queries.filter((query) => run.search_queries?.includes(query)).length +
          " из " +
          run.planned_queries.length +
          "."
      )
    );
  }
  const limits = [
    reportItem(STRUCTURED_REPORT_NOTICE),
    ...(!completed
      ? [
          reportItem(
            "Исследование не завершено; отчёт предварительный. Статус: " + run.status + "."
          )
        ]
      : []),
    ...(run.next_index < run.candidates.length ? [reportItem("Не все кандидаты проверены.")] : []),
    ...(coverage.some((row) => row.state !== "lexical_match")
      ? [reportItem("Не по всем аспектам найдено полное совпадение терминов в одной выдержке.")]
      : []),
    ...(!run.answer ? [reportItem("Модельный синтез отсутствует; выводы не сформированы.")] : []),
    ...(run.answer?.gaps.map((gap) => reportItem(gap)) ?? [])
  ];
  return [
    {
      id: "purpose",
      title: "Цель и состояние",
      items: [
        reportItem(run.question),
        reportItem(
          completed ? "Исследование завершено." : "Предварительный отчёт: " + run.status + "."
        )
      ]
    },
    { id: "method", title: "Методология", items: method },
    {
      id: "findings",
      title: "Ключевые выводы",
      items: findings.length
        ? findings.map((row) => reportItem(row.id + " · " + row.text, row.references))
        : [reportItem("Сохранённых аналитических выводов нет.")]
    },
    {
      id: "aspects",
      title: "Охват вопросов",
      items: coverage.length
        ? coverage.map((row) =>
            reportItem(
              row.label +
                ": " +
                COVERAGE_LABELS[row.state] +
                " (" +
                row.matched +
                "/" +
                row.total +
                ").",
              row.references.map((ref) => ref.sourceId + ":" + ref.excerptId)
            )
          )
        : [reportItem("Лексические аспекты не определены.")]
    },
    {
      id: "conflicts",
      title: "Расхождения",
      items: [
        ...disagreements.map((row) => reportItem(row.id + " · " + row.text, row.references)),
        reportItem(
          "Потенциальных числовых расхождений в сохранённых выдержках: " +
            review.differenceCount +
            "."
        ),
        ...review.differences.map((pair) =>
          reportItem(
            pair.leftValue +
              " / " +
              pair.rightValue +
              " " +
              pair.unit +
              " — требуется проверка контекста.",
            [pair.left, pair.right]
          )
        ),
        reportItem("Отсутствие сигнала не доказывает согласованность источников.")
      ]
    },
    { id: "limits", title: "Ограничения и пробелы", items: limits },
    {
      id: "next",
      title: "Вопросы для дальнейшей проверки",
      items: run.answer?.follow_up_questions?.length
        ? run.answer.follow_up_questions.map((question) => reportItem(question))
        : [reportItem("Дополнительные вопросы не сформированы.")]
    },
    {
      id: "evidence",
      title: "Реестр свидетельств",
      items: review.sources.length
        ? review.sources.map((source) =>
            reportItem(
              source.id +
                " · " +
                source.host +
                " · " +
                source.group +
                " · " +
                (source.snapshot ? "дайджест сохранён" : "без дайджеста"),
              Array.from({ length: source.excerptCount }, (_, i) => source.id + ":E" + (i + 1))
            )
          )
        : [reportItem("Пригодных сохранённых источников нет.")]
    }
  ];
}

export type ResearchContinuation = {
  kind: "question" | "gap" | "aspect" | "conflict";
  label: string;
  question: string;
};
const continuationText = (text: string, limit: number) =>
  text.trim().replace(/\s+/gu, " ").slice(0, limit).toWellFormed();

/** Local editable drafts only. Never dispatch a search or model from a saved report. */
export function researchContinuations(run: StructuredReportInput): ResearchContinuation[] {
  if (run.status !== "completed") return [];
  const original = continuationText(run.question, 1100);
  const items: ResearchContinuation[] = [];
  const seen = new Set([continuationText(run.question, 2000).toLowerCase()]);
  const add = (kind: ResearchContinuation["kind"], label: string, focus: string) => {
    const clean = continuationText(focus, 450);
    if (!clean || items.length >= 10) return;
    const question = continuationText("Исходная тема: " + original + ". Уточнить: " + clean, 2000);
    const key = question.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ kind, label: continuationText(label, 240), question });
  };
  for (const question of run.answer?.follow_up_questions ?? []) add("question", question, question);
  for (const gap of run.answer?.gaps ?? [])
    add("gap", gap, "Какие источники и данные могут устранить пробел: " + gap + "?");
  for (const aspect of researchCoverage({
    question: run.question,
    sources: run.sources,
    ...(run.planned_queries ? { planned_queries: run.planned_queries } : {})
  }))
    if (aspect.state !== "lexical_match")
      add("aspect", aspect.label, "Найти дополнительные свидетельства по аспекту: " + aspect.label);
  for (const pair of reviewResearchSources(run.sources).differences.slice(0, 3))
    add(
      "conflict",
      pair.left +
        " / " +
        pair.right +
        ": " +
        pair.leftValue +
        " / " +
        pair.rightValue +
        " " +
        pair.unit,
      "Сопоставить период, методику и контекст двух выдержек: «" +
        continuationText(pair.leftQuote, 180) +
        "» и «" +
        continuationText(pair.rightQuote, 180) +
        "»."
    );
  return items;
}

export type ContinuationSource = ReviewSource & { title?: string | undefined };
export type ResearchContinuationDelta = {
  newSources: number;
  reusedSnapshots: number;
  sameDigest: number;
  changedDigest: number;
  unknownVersion: number;
  absentParentSources: number;
};
/** Compare only saved readable source URLs and digests, not the truth of conclusions. */
export function researchContinuationDelta(
  parent: readonly ContinuationSource[],
  child: readonly ContinuationSource[]
): ResearchContinuationDelta {
  const prior = new Map(parent.filter((s) => s.status === "read").map((s) => [s.url, s]));
  const next = new Map(child.filter((s) => s.status === "read").map((s) => [s.url, s]));
  const result = {
    newSources: 0,
    reusedSnapshots: 0,
    sameDigest: 0,
    changedDigest: 0,
    unknownVersion: 0,
    absentParentSources: 0
  };
  for (const [url, source] of next) {
    const old = prior.get(url);
    if (!old) result.newSources++;
    else if (!old.content_digest || !source.content_digest) result.unknownVersion++;
    else if (old.content_digest !== source.content_digest) result.changedDigest++;
    else if (source.reused_from_run_id) result.reusedSnapshots++;
    else result.sameDigest++;
  }
  for (const url of prior.keys()) if (!next.has(url)) result.absentParentSources++;
  return result;
}
