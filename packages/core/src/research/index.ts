/** Bounded source-grounded research, with optional accounted model synthesis. */
import {
  researchCoverage,
  COVERAGE_LABELS,
  reviewResearchSources,
  sourceReviewLines,
  auditResearchClaims,
  claimAuditDetail,
  CLAIM_AUDIT_NOTICE,
  structuredResearchReport
} from "@cosmora/contracts/research-evidence";
import { createHash } from "node:crypto";
import { RESEARCH_CLAIM_LABELS, researchClaimKind } from "@cosmora/contracts";
import { parseResearchVisuals, type ResearchVisual } from "./visual-evidence.js";
export type { ResearchVisual, ResearchVisualPoint } from "./visual-evidence.js";

export const RESEARCH_LIMITS = {
  maxSources: 4,
  maxCandidates: 5,
  maxExtractCharacters: 12_000,
  maxPageBytes: 160_000,
  maxRobotsBytes: 32_000,
  maxRunMilliseconds: 45_000,
  maxRequestMilliseconds: 9_000,
  maxAttempts: 3,
  maxSynthesisInputChars: 11_000,
  maxSynthesisOutputChars: 12_000,
  maxSynthesisOutputTokens: 900
} as const;

export type ResearchSearchMode = "search" | "deep_search" | "deep_research";

/** Server-side limits, not targets or promises. Legacy callers keep the v1 profile. */
export const RESEARCH_PROFILES = {
  search: { ...RESEARCH_LIMITS, maxQueries: 1 },
  deep_search: {
    ...RESEARCH_LIMITS,
    maxQueries: 5,
    maxCandidates: 16,
    maxSources: 8,
    maxRunMilliseconds: 90_000,
    maxSynthesisInputChars: 24_000,
    maxSynthesisOutputChars: 24_000,
    maxSynthesisOutputTokens: 1800
  },
  deep_research: {
    ...RESEARCH_LIMITS,
    maxQueries: 10,
    maxCandidates: 30,
    maxSources: 12,
    maxRunMilliseconds: 180_000,
    maxSynthesisInputChars: 40_000,
    maxSynthesisOutputChars: 40_000,
    maxSynthesisOutputTokens: 3000
  }
} as const;

export function researchProfile(mode?: ResearchSearchMode) {
  return RESEARCH_PROFILES[mode ?? "search"];
}

export interface ResearchScope {
  max_queries?: number;
  max_sources?: number;
  language?: string;
  time_range?: "day" | "month" | "year";
  allow_domains?: string[];
  exclude_domains?: string[];
  prefer_domains?: string[];
}
export function normalizeResearchScope(
  raw: unknown,
  mode?: ResearchSearchMode
): ResearchScope | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("RESEARCH_SCOPE_INVALID");
  const v = raw as Record<string, unknown>,
    base = researchProfile(mode),
    out: ResearchScope = {};
  if (
    Object.keys(v).some(
      (k) =>
        ![
          "max_queries",
          "max_sources",
          "language",
          "time_range",
          "allow_domains",
          "exclude_domains",
          "prefer_domains"
        ].includes(k)
    )
  )
    throw Error("RESEARCH_SCOPE_INVALID");
  const number = (n: unknown, max: number): number => {
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > max)
      throw Error("RESEARCH_SCOPE_INVALID");
    return n;
  };
  if (v.max_queries !== undefined) out.max_queries = number(v.max_queries, base.maxQueries);
  if (v.max_sources !== undefined) out.max_sources = number(v.max_sources, base.maxSources);
  if (v.language !== undefined) {
    if (typeof v.language !== "string" || !/^[a-z]{2}(?:-[A-Z]{2})?$/u.test(v.language))
      throw Error("RESEARCH_SCOPE_INVALID");
    out.language = v.language;
  }
  if (v.time_range !== undefined) {
    if (v.time_range !== "day" && v.time_range !== "month" && v.time_range !== "year")
      throw Error("RESEARCH_SCOPE_INVALID");
    out.time_range = v.time_range;
  }
  for (const key of ["allow_domains", "exclude_domains", "prefer_domains"] as const) {
    const value = v[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length > 8) throw Error("RESEARCH_SCOPE_INVALID");
    const domains: string[] = [];
    for (const entry of value as unknown[]) {
      if (typeof entry !== "string" || entry.length > 253) throw Error("RESEARCH_SCOPE_INVALID");
      const domain = entry.trim().toLowerCase();
      if (
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(
          domain
        ) ||
        domain.endsWith(".local") ||
        domain.endsWith(".localhost") ||
        domain.endsWith(".internal")
      )
        throw Error("RESEARCH_SCOPE_INVALID");
      if (!domains.includes(domain)) domains.push(domain);
    }
    if (domains.length) out[key] = domains.sort();
  }
  return Object.keys(out).length ? out : undefined;
}
export function researchRunProfile(run: Pick<ResearchRun, "search_mode" | "scope">) {
  const base = researchProfile(run.search_mode);
  return {
    ...base,
    maxQueries: Math.min(base.maxQueries, run.scope?.max_queries ?? base.maxQueries),
    maxSources: Math.min(base.maxSources, run.scope?.max_sources ?? base.maxSources)
  };
}
const matchesResearchDomain = (host: string, domain: string) =>
  host === domain || host.endsWith("." + domain);
export function researchDomainAllowed(url: string, scope?: ResearchScope): boolean {
  try {
    const canonical = canonicalResearchUrl(url);
    if (!canonical) return false;
    const host = new URL(canonical).hostname.replace(/\.$/u, "");
    return (
      !scope?.exclude_domains?.some((d) => matchesResearchDomain(host, d)) &&
      (!scope?.allow_domains?.length ||
        scope.allow_domains.some((d) => matchesResearchDomain(host, d)))
    );
  } catch {
    return false;
  }
}
export function prioritizeResearchDomains<T extends { url: string }>(
  items: readonly T[],
  scope?: ResearchScope
): T[] {
  const accepted = items.filter((item) => researchDomainAllowed(item.url, scope));
  const preferred = (item: T) =>
    Number(
      scope?.prefer_domains?.some((d) =>
        matchesResearchDomain(new URL(item.url).hostname.replace(/\.$/u, ""), d)
      ) ?? false
    );
  return accepted.sort((a, b) => preferred(b) - preferred(a));
}
export function researchScopeSummary(scope: ResearchScope): string[] {
  return [
    ...(scope.max_queries !== undefined ? ["Запросов: до " + scope.max_queries] : []),
    ...(scope.max_sources !== undefined ? ["Прочитанных страниц: до " + scope.max_sources] : []),
    ...(scope.language ? ["Язык поисковой выдачи: " + scope.language] : []),
    ...(scope.time_range
      ? ["Период выдачи (фильтр поисковика, дата публикации не подтверждена): " + scope.time_range]
      : []),
    ...(scope.allow_domains?.length
      ? ["Разрешённые домены: " + scope.allow_domains.join(", ")]
      : []),
    ...(scope.exclude_domains?.length
      ? ["Исключённые домены: " + scope.exclude_domains.join(", ")]
      : []),
    ...(scope.prefer_domains?.length
      ? ["Приоритетные домены: " + scope.prefer_domains.join(", ")]
      : [])
  ];
}

export type ResearchStatus =
  | "queued"
  | "searching"
  | "reading"
  | "synthesizing"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";
export type SourceStatus =
  "read" | "duplicate" | "robots_denied" | "network_denied" | "unavailable";
export type ResearchSourceFailure =
  | "ROBOTS_DENIED"
  | "NETWORK_DENIED"
  | "SOURCE_TEMPORARY"
  | "SOURCE_UNREACHABLE"
  | "SOURCE_TOO_LARGE"
  | "SOURCE_UNSUPPORTED_FORMAT"
  | "NO_RELEVANT_EXCERPTS"
  | `HTTP_${number}`;
export const RESEARCH_ORIGIN_LABELS = {
  primary: "Первичный источник",
  independent: "Независимое подтверждение"
} as const;
export type ResearchSourceOrigin = keyof typeof RESEARCH_ORIGIN_LABELS;
export interface ResearchSource {
  title: string;
  url: string;
  snippet: string;
  status: SourceStatus;
  passages: string[];
  checked_at: string;
  failure_reason?: ResearchSourceFailure;
  content_digest?: string;
  duplicate_of?: string;
  duplicate_in_parent?: { run_id: string; source_id: string };
  reused_from_run_id?: string;
  project_source_id?: string;
  origin?: { role: ResearchSourceOrigin; note: string };
}
export interface ResearchCandidate {
  title: string;
  url: string;
  snippet: string;
}
export interface ResearchCitation {
  source_id: string;
  excerpt_id: string;
}
export interface ResearchClaim {
  text: string;
  citations: ResearchCitation[];
}
export interface ResearchAnswer {
  summary: ResearchClaim[];
  disagreements: ResearchClaim[];
  gaps: string[];
  follow_up_questions?: string[];
  visuals?: ResearchVisual[];
}
export type ResearchModelPhase = "pending" | "dispatching" | "settled" | "uncertain" | "failed";
export interface ResearchModelState {
  phase: ResearchModelPhase;
  run_id: string | null;
  usage_state: "none" | "reserved" | "committed" | "uncertain";
  error_code: string | null;
  revision: number;
}
/** Persistent pointers only. Private passages are resolved by the API on each view. */
export interface ResearchDocumentPin {
  file_id: string;
  updated_at: string;
  fragments: { chunk_id: number; sha256: string }[];
}
export interface ResearchDocumentEvidence {
  documents: {
    name: string;
    excerpts: {
      ref: string;
      citation: string;
      quote: string;
      finding: string;
      chunk_id: number;
      sha256: string;
      file_id: string;
    }[];
  }[];
  differences: {
    left: string;
    right: string;
    leftValue: string;
    rightValue: string;
    unit: string;
  }[];
}
export interface ResearchRun {
  project_documents?: ResearchDocumentPin[];
  id: string;
  owner_id: string;
  actor_id: string;
  project_id: string;
  question: string;
  search_mode?: ResearchSearchMode;
  scope?: ResearchScope;
  /** Explicit owner-approved query order; no automatic variants if present. */
  planned_queries?: string[];
  /** Successful queries are checkpointed alongside their candidates. */
  search_queries?: string[];
  parent_run_id?: string;
  reuse_parent_evidence?: boolean;
  excluded_source_ids?: string[];
  activity?: {
    searches: number;
    read_attempts: number;
    reused: number;
    model_dispatches: number;
    warp?: {
      completed_batches: number;
      parallel_batches: number;
      max_batch_size: number;
      read_wall_ms: number;
      summed_read_ms: number;
      robots_cache_hits: number;
      planning_cache_hits?: number;
      prepared_pages?: number;
      throttled_batches?: number;
    };
  };
  status: ResearchStatus;
  stage: string;
  candidates: ResearchCandidate[];
  /** Provider result rows before the bounded candidate selection. */
  discovery_count?: number;
  next_index: number;
  sources: ResearchSource[];
  attempts: number;
  error_code: string | null;
  model_requested?: boolean;
  initial_model_requested?: boolean;
  answer?: ResearchAnswer | null;
  /** Verifiable receipts attached to the user-visible Research run. */
  receipts?: ResearchSourceReceipt[];
  model?: ResearchModelState;
  created_at: string;
  updated_at: string;
}

export function canonicalResearchUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      (url.port && url.port !== (url.protocol === "https:" ? "443" : "80"))
    )
      return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.+|fbclid|gclid|yclid|ref_src)$/i.test(key)) url.searchParams.delete(key);
    }
    url.hostname = url.hostname.toLowerCase();
    return url.href;
  } catch {
    return null;
  }
}

export function deduplicateCandidates(
  items: readonly ResearchCandidate[],
  limit: number = RESEARCH_LIMITS.maxCandidates
): ResearchCandidate[] {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > RESEARCH_PROFILES.deep_research.maxCandidates
  )
    throw Error("INVALID_CANDIDATE_LIMIT");
  const seen = new Set<string>();
  const output: ResearchCandidate[] = [];
  for (const item of items) {
    const url = canonicalResearchUrl(item.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    output.push({ title: item.title.slice(0, 180), url, snippet: item.snippet.slice(0, 700) });
    if (output.length >= limit) break;
  }
  return output;
}

const decodeEntity = (value: string): string => {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " "
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (whole, key: string) => {
    const lower = key.toLowerCase();
    if (lower in named) return named[lower] ?? whole;
    const number = lower.startsWith("#x")
      ? parseInt(lower.slice(2), 16)
      : lower.startsWith("#")
        ? parseInt(lower.slice(1), 10)
        : NaN;
    return Number.isInteger(number) &&
      number > 0 &&
      number <= 0x10ffff &&
      !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number)
      : whole;
  });
};

/** HTML is always untrusted data. Never execute or follow links embedded in it. */
export function extractResearchText(html: string): string {
  return decodeEntity(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template|iframe|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<(p|h[1-6]|li|article|section|div|br|tr)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/\r/g, "")
      .replace(/[\t ]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .slice(0, RESEARCH_LIMITS.maxExtractCharacters)
  );
}

export function researchPassages(text: string, question: string): string[] {
  return createResearchPassageSelector(question)(text);
}

/** Prepare immutable question terms once per attempt; no global or cross-user cache. */
export function createResearchPassageSelector(question: string): (text: string) => string[] {
  const terms = [
    ...new Set(
      (question.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter(
        (word) =>
          ![
            "какие",
            "почему",
            "когда",
            "который",
            "помоги",
            "about",
            "what",
            "when",
            "where"
          ].includes(word)
      )
    )
  ].slice(0, 15);
  return (text) => {
    const paragraphs = text
      .split(/\n+/)
      .map((part) => part.trim())
      .filter((part) => part.length >= 45);
    const ranked = paragraphs.map((paragraph, index) => {
      const lower = paragraph.toLowerCase();
      return {
        paragraph,
        index,
        score: terms.reduce((sum, word) => sum + (lower.includes(word) ? 1 : 0), 0)
      };
    });
    ranked.sort((a, b) => b.score - a.score || a.index - b.index);
    const excerpts = ranked
      .filter((item) => item.score > 0 || terms.length === 0)
      .map(({ paragraph }) => paragraph.slice(0, 460));
    return [...new Set(excerpts)].slice(0, 3);
  };
}

/** The only source IDs a model is allowed to cite are provided here, not URLs from its output. */
export function researchEvidence(run: ResearchRun) {
  return run.sources.flatMap((source, index) =>
    source.status === "read"
      ? source.passages.map((excerpt, passageIndex) => ({
          source_id: `S${index + 1}`,
          excerpt_id: `E${passageIndex + 1}`,
          title: source.title,
          url: source.url,
          excerpt
        }))
      : []
  );
}

/** Format agreed with OpenCode №1 (integration owner): a claim receipt is the
 * minimal verifiable binding of an assertion to the exact trusted excerpt. */
export interface ResearchSourceReceipt {
  format: "kosmora.source-receipt.v1";
  claim: string;
  source_id: string;
  excerpt_id: string;
  title: string;
  url: string;
  /** Stable source-exclusion ID across scans of the same canonical URL. */
  project_source_id?: string;
  checked_at: string;
  content_digest: string | null;
  excerpt_sha256: string;
  position: number;
  /** Quote is data from the trusted read snapshot, not proof of truth. */
  quote: string;
  /** Literal comparison with this saved snapshot; not independent fact verification. */
  verification?: {
    source_quote_verified: boolean;
    claim_assessment: "verified" | "unconfirmed" | "refuted";
    reason: string;
  };
}
export function researchSourceReceipts(
  run: ResearchRun,
  answer: ResearchAnswer
): ResearchSourceReceipt[] {
  const evidence = new Map(
    researchEvidence(run).map((item) => [`${item.source_id}:${item.excerpt_id}`, item])
  );
  const byId = new Map(run.sources.map((source, index) => [`S${index + 1}`, source]));
  const visualClaims = (answer.visuals ?? []).flatMap((chart) =>
    chart.points.map((point) => ({
      text: point.quote,
      citations: [{ source_id: point.source_id, excerpt_id: point.excerpt_id }]
    }))
  );
  return [...answer.summary, ...answer.disagreements, ...visualClaims].flatMap((claim) =>
    claim.citations.flatMap((citation) => {
      const key = `${citation.source_id}:${citation.excerpt_id}`;
      const item = evidence.get(key);
      const source = byId.get(citation.source_id);
      if (!item || !source) return [];
      return [
        {
          format: "kosmora.source-receipt.v1" as const,
          claim: claim.text,
          source_id: citation.source_id,
          excerpt_id: citation.excerpt_id,
          title: source.title,
          url: source.url,
          project_source_id: createHash("sha256").update(source.url).digest("hex"),
          checked_at: source.checked_at,
          content_digest: source.content_digest ?? null,
          excerpt_sha256: createHash("sha256").update(item.excerpt).digest("hex"),
          position: Number(citation.excerpt_id.slice(1)) - 1,
          quote: item.excerpt,
          ...(run.search_mode && run.search_mode !== "search"
            ? { verification: checkResearchReceipt(claim.text, item, source) }
            : {})
        }
      ];
    })
  );
}

/** A confirmed new fact may redirect the next research step. The revised
 * question explicitly names the conflicting evidence date; it never claims the
 * new fact is true or silently discards older contradictions. */
export function reviseResearchQuestion(
  question: string,
  newFact: { text: string; checked_at: string; source_id: string },
  priorGaps: readonly string[] = []
): string {
  const base = question.trim();
  if (!base || !newFact.text?.trim()) throw Error("INVALID_RESEARCH_REVISION");
  const hint = `Уточнить с учётом проверенной ${newFact.checked_at} выдержки ${newFact.source_id}: ${newFact.text.trim().slice(0, 400)}`;
  const gaps = priorGaps.filter((gap) => gap.trim()).slice(0, 3);
  return [base, hint, ...gaps].join(" | ").slice(0, 2000);
}

/** Validate the model's *references* against real excerpts; semantic truth still needs human review. */
export function parseResearchAnswer(raw: string, run: ResearchRun): ResearchAnswer {
  if (raw.length > researchProfile(run.search_mode).maxSynthesisOutputChars)
    throw Error("SYNTHESIS_TOO_LONG");
  let data: unknown;
  try {
    data = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
  } catch {
    throw Error("SYNTHESIS_INVALID_JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error("SYNTHESIS_INVALID_SCHEMA");
  const object = data as Record<string, unknown>;
  if (
    Object.keys(object).some(
      (key) => !["summary", "disagreements", "gaps", "follow_up_questions", "visuals"].includes(key)
    )
  )
    throw Error("SYNTHESIS_INVALID_SCHEMA");
  const evidence = new Set(
    researchEvidence(run).map((item) => `${item.source_id}:${item.excerpt_id}`)
  );
  const validateText = (value: unknown, maxLength: number): value is string =>
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= maxLength &&
    !/https?:\/\/|www\.|\[S\d+\]|\bS\d+[:.]E\d+\b/iu.test(value);
  const claims = (value: unknown, max: number, allowEmpty: boolean): ResearchClaim[] => {
    if (!Array.isArray(value) || value.length > max || (!allowEmpty && value.length === 0))
      throw Error("SYNTHESIS_INVALID_SCHEMA");
    return value.map((item: unknown) => {
      if (!item || typeof item !== "object" || Array.isArray(item))
        throw Error("SYNTHESIS_INVALID_SCHEMA");
      const claim = item as Record<string, unknown>;
      if (
        Object.keys(claim).some((key) => !["text", "citations"].includes(key)) ||
        !validateText(claim.text, 1100) ||
        !Array.isArray(claim.citations) ||
        !claim.citations.length ||
        claim.citations.length > 4
      )
        throw Error("SYNTHESIS_INVALID_CITATION");
      const citations = claim.citations.map((item: unknown) => {
        if (!item || typeof item !== "object" || Array.isArray(item))
          throw Error("SYNTHESIS_INVALID_CITATION");
        const cite = item as Record<string, unknown>;
        if (
          Object.keys(cite).some((key) => !["source_id", "excerpt_id"].includes(key)) ||
          typeof cite.source_id !== "string" ||
          typeof cite.excerpt_id !== "string" ||
          !evidence.has(`${cite.source_id}:${cite.excerpt_id}`)
        )
          throw Error("SYNTHESIS_INVALID_CITATION");
        return { source_id: cite.source_id, excerpt_id: cite.excerpt_id };
      });
      return { text: claim.text, citations };
    });
  };
  const summary = claims(object.summary, 8, false);
  const disagreements = claims(object.disagreements, 5, true);
  if (
    !Array.isArray(object.gaps) ||
    object.gaps.length > 8 ||
    !object.gaps.every((text) => validateText(text, 500))
  )
    throw Error("SYNTHESIS_INVALID_SCHEMA");
  const questions = object.follow_up_questions;
  if (
    questions !== undefined &&
    (!Array.isArray(questions) ||
      questions.length > 3 ||
      !questions.every(
        (text) => validateText(text, 240) && text.trim().length >= 8 && text.trim().endsWith("?")
      ))
  )
    throw Error("SYNTHESIS_INVALID_SCHEMA");
  const visuals = parseResearchVisuals(object.visuals, researchEvidence(run));
  return {
    summary,
    disagreements,
    gaps: object.gaps,
    ...(visuals.length ? { visuals } : {}),
    ...(questions?.length
      ? { follow_up_questions: [...new Set(questions.map((text: string) => text.trim()))] }
      : {})
  };
}

/** Explicit claim check against a TRUSTED source excerpt from the run.
 *
 * The caller may pass only data that came from `researchEvidence(run)` — never
 * from model/client output. A matching token is not proof of truth; numbers are
 * compared with their boundaries and unit, and an ambiguous subject, criterion,
 * negation, unit or page version yields `unconfirmed`, never `verified`. */
export interface ResearchClaimCheckInput {
  evidence: ReturnType<typeof researchEvidence>[number];
  claim_text: string;
  expected_value: string;
  expected_unit: string;
  trusted_page_version: string;
  cited_page_version: string;
  trusted_snapshot_digest: string;
  cited_snapshot_digest: string;
}
export interface ResearchClaimCheckReport {
  source_quote_verified: boolean;
  claim_assessment: "verified" | "unconfirmed" | "refuted";
  reason: string;
}
const NUMBER_WITH_UNIT = /(\d[\d\s\u00a0\u202f]*[.,]?\d*)\s*([^\s\d,.;:!?]+)?/gu;

export function verifyResearchClaim(input: ResearchClaimCheckInput): ResearchClaimCheckReport {
  const { evidence, claim_text, expected_value, expected_unit } = input;
  const fail = (reason: string): ResearchClaimCheckReport => ({
    source_quote_verified: false,
    claim_assessment: "unconfirmed",
    reason
  });

  // The excerpt must belong to the trusted snapshot the claim cites.
  if (
    !input.trusted_snapshot_digest ||
    input.cited_snapshot_digest !== input.trusted_snapshot_digest ||
    input.cited_page_version !== input.trusted_page_version ||
    input.trusted_page_version !== evidence.excerpt_id
  )
    return fail("Цитата не привязана к доверенному снимку/версии страницы.");
  if (!claim_text.trim() || !expected_value.trim() || !expected_unit.trim())
    return fail("Не задано утверждение, значение или единица.");
  // Ambiguity checks MUST run before the literal excerpt match: otherwise a
  // negation copied into claim_text would match the very excerpt that contains it.
  if (/(?<!\p{L})(?:не|никогда|кроме|исключ|без)(?!\p{L})/iu.test(claim_text))
    return fail("Отрицание требует явной проверки источника.");
  const claim = claim_text.trim();
  const claimStart = evidence.excerpt.indexOf(claim);
  if (claimStart < 0) return fail("Текст утверждения отсутствует в доверенной выдержке.");

  // Compare the numeric literal WITH boundaries and its unit. Never multiply by
  // 1000/1024/12 or accept a substring match such as "50" inside "5000".
  const wanted = expected_value.trim();
  const unit = expected_unit.trim();
  let found = false;
  // Only the cited claim may supply its value and unit, not an adjacent sentence.
  for (const match of claim.matchAll(NUMBER_WITH_UNIT)) {
    const value = match[1]!.replace(/[\s\u00a0\u202f]/g, "");
    const matchedUnit = (match[2] ?? "").replace(/[.,;:!?]+$/u, "");
    if (value !== wanted || matchedUnit !== unit) continue;
    // A number is only unambiguous when it is not part of a longer literal.
    const offset = claimStart + match.index;
    const before = evidence.excerpt.slice(0, offset).match(/[\p{L}\p{N}.,+−–—-]$/u);
    const after = evidence.excerpt.slice(offset + match[0].length).match(/^[\p{L}\p{N}]/u);
    if (before || after) continue;
    found = true;
    break;
  }
  if (!found)
    return fail(
      `Значение ${JSON.stringify(wanted)} ${JSON.stringify(unit)} не найдено с границами и единицей в выдержке.`
    );
  return {
    source_quote_verified: true,
    claim_assessment: "verified",
    reason: "Значение, единица, версия и снимок совпали с доверенной выдержкой."
  };
}

/** Honest, read-only view of snapshot identity, boundedness and contradictions.
 * Used by both exported report formats so they cannot disagree. */
function checkResearchReceipt(
  claim: string,
  evidence: ReturnType<typeof researchEvidence>[number],
  source: ResearchSource
): ResearchClaimCheckReport {
  const unconfirmed = (reason: string): ResearchClaimCheckReport => ({
    source_quote_verified: false,
    claim_assessment: "unconfirmed",
    reason
  });
  const digest = source.content_digest;
  if (!digest || !evidence.excerpt.includes(claim.trim()))
    return unconfirmed("Вывод не совпадает дословно с доверенной выдержкой или нет снимка.");
  const numbers = [...claim.matchAll(NUMBER_WITH_UNIT)];
  if (!numbers.length)
    return {
      source_quote_verified: true,
      claim_assessment: "unconfirmed",
      reason: "Дословная выдержка найдена; истинность утверждения отдельно не проверена."
    };
  for (const match of numbers) {
    const unit = (match[2] ?? "").replace(/[.,;:!?]+$/u, "");
    if (!unit) return unconfirmed("Число без однозначной единицы требует отдельной проверки.");
    const checked = verifyResearchClaim({
      evidence,
      claim_text: claim,
      expected_value: match[1]!.replace(/[\s\u00a0\u202f]/g, ""),
      expected_unit: unit,
      trusted_page_version: evidence.excerpt_id,
      cited_page_version: evidence.excerpt_id,
      trusted_snapshot_digest: digest,
      cited_snapshot_digest: digest
    });
    if (!checked.source_quote_verified) return checked;
  }
  return {
    source_quote_verified: true,
    claim_assessment: "unconfirmed",
    reason: "Числа и единицы совпадают со снимком; независимая истинность не установлена."
  };
}

export interface ResearchSnapshotView {
  snapshots: { id: string; digest: string; checked_at: string }[];
  read_count: number;
  candidate_count: number;
  checked_count: number;
  max_sources: number;
  attempts: number;
  max_attempts: number;
  truncated_by_limits: boolean;
  contradictions: string[];
}
export function researchSnapshotView(run: ResearchRun): ResearchSnapshotView {
  const snapshots = run.sources.flatMap((source, index) =>
    source.status === "read" && source.content_digest
      ? [
          {
            id: `S${index + 1}`,
            digest: source.content_digest.slice(0, 12),
            checked_at: source.checked_at
          }
        ]
      : []
  );
  const read_count = run.sources.filter((source) => source.status === "read").length;
  return {
    snapshots,
    read_count,
    candidate_count: run.candidates.length,
    checked_count: run.next_index,
    max_sources: researchRunProfile(run).maxSources,
    attempts: run.attempts,
    max_attempts: RESEARCH_LIMITS.maxAttempts,
    truncated_by_limits: run.candidates.length > run.next_index,
    contradictions: (run.answer?.disagreements ?? []).map((claim) => claim.text)
  };
}

const safeMarkdown = (text: string): string =>
  text.replace(/[\r\n]/g, " ").replace(/[\\`*_{}[\]()#+!<>|]/g, "\\$&");

/** The excerpt and claim already appear in the report. List each cited snapshot once. */
function citedExcerptReceipts(run: ResearchRun) {
  return [
    ...new Map(
      run.receipts?.map((receipt) => [`${receipt.source_id}:${receipt.excerpt_id}`, receipt])
    ).values()
  ];
}

function documentMarkdown(evidence: ResearchDocumentEvidence): string[] {
  const link = (ref: string) => `[${ref}](#excerpt-${ref.replace(":", "-")})`;
  const lines = [
    "## Документы проекта",
    "",
    "Локальное сопоставление. Фрагменты документов не передавались поисковику или модели.",
    ""
  ];
  for (const doc of evidence.documents) {
    if (!doc.excerpts.length)
      lines.push(`- ${safeMarkdown(doc.name)} — совпадений по запросу нет.`);
    for (const entry of doc.excerpts)
      lines.push(`- ${safeMarkdown(entry.finding)} ${link(entry.ref)}`);
  }
  for (const d of evidence.differences)
    lines.push(
      "",
      `Возможное расхождение · ${link(d.left)} ${d.leftValue} и ${link(d.right)} ${d.rightValue} ${d.unit}. Сверьте условия.`
    );
  for (const doc of evidence.documents)
    for (const entry of doc.excerpts) {
      lines.push(
        "",
        `<a id="excerpt-${entry.ref.replace(":", "-")}"></a>`,
        "",
        `**${entry.ref}** · ${safeMarkdown(entry.citation)}`,
        "",
        ...entry.quote.split(/\r?\n/).map((line) => "> " + safeMarkdown(line))
      );
    }
  return [...lines, ""];
}

function documentHtml(evidence: ResearchDocumentEvidence): string {
  const h = escapeResearchHtml;
  const link = (ref: string) => `<a href="#excerpt-${h(ref.replace(":", "-"))}">${h(ref)}</a>`;
  const findings = evidence.documents
    .map((doc) =>
      doc.excerpts.length
        ? doc.excerpts.map((e) => `<li>${h(e.finding)} ${link(e.ref)}</li>`).join("")
        : `<li>${h(doc.name)} — совпадений по запросу нет.</li>`
    )
    .join("");
  const comparisons = evidence.differences
    .map(
      (d) =>
        `<p>Возможное расхождение · ${link(d.left)} ${h(d.leftValue)} и ${link(d.right)} ${h(d.rightValue)} ${h(d.unit)}. Сверьте условия.</p>`
    )
    .join("");
  const excerpts = evidence.documents
    .flatMap((doc) =>
      doc.excerpts.map(
        (e) =>
          `<blockquote id="excerpt-${h(e.ref.replace(":", "-"))}"><strong>${h(e.ref)}</strong> · ${h(e.citation)}<br>${h(e.quote)}</blockquote>`
      )
    )
    .join("");
  return `<section><h2>Документы проекта</h2><p>Локальное сопоставление. Фрагменты документов не передавались поисковику или модели.</p><ul>${findings}</ul>${comparisons}${excerpts}</section>`;
}

export function researchMarkdown(run: ResearchRun, documents?: ResearchDocumentEvidence): string {
  const included = run.sources.filter(
    (source) => source.status === "read" && source.passages.length
  );
  const lines = [
    `# Исследование: ${safeMarkdown(run.question)}`,
    "",
    `Идентификатор исследования: ${run.id}.`,
    ...(run.parent_run_id ? [`Исходное исследование: ${run.parent_run_id}.`] : []),
    "",
    `Статус: ${run.status}. Создано: ${run.created_at}. Обновлено: ${run.updated_at}.`,
    ...(run.search_mode ? [`Режим: ${run.search_mode}.`] : []),
    ...(run.scope
      ? [
          "",
          "## Настройки поиска",
          ...researchScopeSummary(run.scope).map((line) => "- " + safeMarkdown(line))
        ]
      : []),
    ...(run.planned_queries?.length
      ? [
          "",
          "## Утверждённый план поиска",
          ...run.planned_queries.map(
            (query) =>
              `- ${safeMarkdown(query)} — ${run.search_queries?.includes(query) ? "выполнен" : "не выполнен"}`
          ),
          "Ограничения источников и времени могут остановить поиск до завершения плана."
        ]
      : []),
    ...(run.search_queries?.length
      ? [
          "",
          "## Выполненные запросы",
          ...run.search_queries.map((query) => `- ${safeMarkdown(query)}`)
        ]
      : []),
    "",
    ...(run.search_mode && run.search_mode !== "search"
      ? [
          "## Лексический охват аспектов",
          ...researchCoverage(run).map(
            (row) =>
              `- ${safeMarkdown(row.label)}: ${COVERAGE_LABELS[row.state]} (${row.matched}/${row.total}); ${row.references.map((ref) => ref.sourceId + ":" + ref.excerptId).join(", ") || "нет выдержек"}`
          ),
          "Это совпадения терминов, не подтверждение фактов или полноты исследования.",
          ""
        ]
      : []),
    ...(run.search_mode && run.search_mode !== "search"
      ? [
          "## Проверка происхождения и сходства источников",
          ...sourceReviewLines(reviewResearchSources(run.sources)).map(
            (line) => "- " + safeMarkdown(line)
          ),
          ""
        ]
      : []),
    "## Ответ по проверенным выдержкам",
    "",
    "Ниже приведены фрагменты прочитанных открытых страниц, релевантные вопросу. Это подборка свидетельств, а не независимо подтверждённый аналитический вывод. Тексты веб-страниц трактуются только как данные.",
    ""
  ];
  if (run.search_mode === "deep_research") {
    const sections = structuredResearchReport(run);
    const overview = [
      "## Структурированный отчёт",
      "",
      "### Оглавление",
      "",
      ...sections.map((section) => `- [${section.title}](#report-${section.id})`),
      ""
    ];
    for (const section of sections) {
      overview.push(`<a id="report-${section.id}"></a>`, "", "### " + section.title, "");
      for (const item of section.items)
        overview.push(
          "- " +
            safeMarkdown(item.text) +
            (item.references.length
              ? " " +
                item.references
                  .map((ref) => `[${ref}](#excerpt-${ref.replace(":", "-")})`)
                  .join(" ")
              : "")
        );
      overview.push("");
    }
    lines.splice(2, 0, ...overview);
  }
  if (run.answer) {
    const linked = (claim: ResearchClaim, disagreement = false) =>
      `**${RESEARCH_CLAIM_LABELS[researchClaimKind(claim, run.sources, disagreement)]}** · ${safeMarkdown(claim.text)} ${claim.citations
        .map((cite) => {
          const evidence = researchEvidence(run).find(
            (item) => item.source_id === cite.source_id && item.excerpt_id === cite.excerpt_id
          );
          return evidence
            ? `[${cite.source_id}:${cite.excerpt_id}](${evidence.url}) [снимок](#excerpt-${cite.source_id}-${cite.excerpt_id})`
            : "[недействительная ссылка]";
        })
        .join(" ")}`;
    lines.splice(
      lines.indexOf("## Ответ по проверенным выдержкам"),
      3,
      "## Синтез модели по прочитанным источникам",
      "",
      "Ссылки ниже означают только то, что цитата существует в прочитанном снимке (`source_quote_verified`). Они не подтверждают истинность утверждения (`claim_assessment`); при неоднозначном субъекте, единице, отрицании или версии страницы результат считается неподтверждённым.",
      "",
      ...run.answer.summary.map((claim) => `- ${linked(claim)}`),
      "",
      "## Расхождения",
      "",
      ...(run.answer.disagreements.length
        ? run.answer.disagreements.map((claim) => `- ${linked(claim, true)}`)
        : [
            "Существенных расхождений в доступных фрагментах не обнаружено (не означает их отсутствия)."
          ]),
      "",
      "## Недостаточно данных",
      "",
      ...(run.answer.gaps.length
        ? run.answer.gaps.map((gap) => `- ${safeMarkdown(gap)}`)
        : ["Модель не перечислила пробелы; полнота исследования не гарантируется."]),
      ""
    );
    if (run.answer.follow_up_questions?.length)
      lines.push(
        "",
        "## Вопросы для уточнения",
        "",
        ...run.answer.follow_up_questions.map((question) => `- ${safeMarkdown(question)}`)
      );
  }
  if (run.search_mode === "deep_research" && run.answer) {
    lines.push("", "## Аудит выводов и свидетельств", "", CLAIM_AUDIT_NOTICE, "");
    for (const row of auditResearchClaims(run.sources, run.answer)) {
      lines.push(
        `- **${row.id}** · ${safeMarkdown(row.text)} — ${safeMarkdown(claimAuditDetail(row))}`,
        "  " +
          (row.references.map((ref) => `[${ref}](#excerpt-${ref.replace(":", "-")})`).join(" ") ||
            "Нет доступных ссылок.")
      );
      for (const pair of row.conflicts)
        lines.push(
          `  - Возможное расхождение: [${pair.cited}](#excerpt-${pair.cited.replace(":", "-")}) / [${pair.other}](#excerpt-${pair.other.replace(":", "-")})`
        );
      if (row.conflicts.length < row.conflictCount)
        lines.push(`  - Показано ${row.conflicts.length} из ${row.conflictCount} пар.`);
    }
  }
  const visuals = parseResearchVisuals(run.answer?.visuals, researchEvidence(run));
  if (visuals.length) {
    lines.push(
      "",
      "## Числовые данные из выдержек",
      "",
      "Значения и единицы сопоставлены с буквальными цитатами; смысловая сопоставимость и истинность требуют проверки.",
      ""
    );
    for (const chart of visuals) {
      lines.push(
        "### " + safeMarkdown(chart.title),
        "",
        "| Показатель | Значение | Цитата |",
        "| --- | ---: | --- |"
      );
      for (const point of chart.points)
        lines.push(
          `| ${safeMarkdown(point.label)} | ${point.value} ${safeMarkdown(chart.unit)} | [${point.source_id}:${point.excerpt_id}](#excerpt-${point.source_id}-${point.excerpt_id}) ${safeMarkdown(point.quote)} |`
        );
      lines.push("");
    }
  }
  const receipts = citedExcerptReceipts(run);
  if (receipts.length) {
    lines.push(
      "## Квитанции источников",
      "",
      ...receipts.map(
        ({ source_id, excerpt_id, url, checked_at, content_digest, excerpt_sha256 }) =>
          `- ${source_id}:${excerpt_id} · ${url} · ${checked_at}` +
          (content_digest ? ` · SHA-256 снимка \`${content_digest}\`` : "") +
          ` · SHA-256 выдержки \`${excerpt_sha256}\``
      ),
      ""
    );
  }
  if (!included.length)
    lines.push("Не удалось получить пригодный текст ни одной разрешённой страницы.", "");
  else {
    lines.push("## Краткая сводка с указанием источников", "");
    for (const source of included) {
      const id = `S${run.sources.indexOf(source) + 1}`;
      lines.push(
        `${id}. ${safeMarkdown(source.passages[0]!.slice(0, 260))} [${id}:E1](${source.url})`
      );
    }
    lines.push("");
  }
  if (documents) lines.push(...documentMarkdown(documents));
  lines.push("## Подтверждающие фрагменты", "");
  for (const source of included) {
    const id = `S${run.sources.indexOf(source) + 1}`;
    lines.push(`### ${id}. ${safeMarkdown(source.title)}`, "");
    for (const [index, passage] of source.passages.entries()) {
      lines.push(`<a id="excerpt-${id}-E${index + 1}"></a>`, "", `**${id}:E${index + 1}**`, "");
      lines.push(...passage.split(/\r?\n/).map((line) => `> ${safeMarkdown(line)}`), "");
    }
    lines.push(`Источник ${id}: ${source.url}`, "");
  }
  lines.push("## Реестр источников", "");
  for (const [index, source] of run.sources.entries()) {
    lines.push(
      `S${index + 1}. ${safeMarkdown(source.title)} — ${source.url} (${source.status}; ${source.checked_at})${source.failure_reason ? ` — ${source.failure_reason}` : ""}${source.content_digest ? ` — SHA-256 ${source.content_digest}` : ""}${source.duplicate_of ? ` — совпадает со снимком ${source.duplicate_of}` : ""}${source.duplicate_in_parent ? ` — копия ${source.duplicate_in_parent.source_id} из прежнего отчёта ${source.duplicate_in_parent.run_id}` : ""}${source.origin ? ` — отметка владельца «${RESEARCH_ORIGIN_LABELS[source.origin.role]}»: ${safeMarkdown(source.origin.note)}` : ""}`
    );
  }
  // Honest deduplication: identical bounded text is ONE source, never several
  // independent confirmations. Disagreements are preserved, never resolved by
  // majority, and a lexical heuristic is never called semantic proof.
  const digestGroups = new Map<string, string[]>();
  for (const [index, source] of run.sources.entries()) {
    if (source.status !== "read" || !source.content_digest) continue;
    const id = `S${index + 1}`;
    const group = digestGroups.get(source.content_digest) ?? [];
    group.push(id);
    digestGroups.set(source.content_digest, group);
  }
  const duplicates = [...digestGroups.values()].filter((group) => group.length > 1);
  const duplicateSourceCount = run.sources.filter((s) => s.status === "duplicate").length;
  lines.push("", "## Дубли и противоречия", "");
  lines.push(
    duplicates.length
      ? `Дословно совпавших групп источников: ${duplicates.length} (${duplicates
          .map((group) => group.join(", "))
          .join("; ")}). Это один и тот же текст, а не независимые подтверждения.`
      : "Дословных дубликатов среди прочитанных страниц не обнаружено; это не доказывает независимость источников."
  );
  if (duplicateSourceCount)
    lines.push(
      `Помечено дубликатами при чтении: ${duplicateSourceCount}. Они не добавляют голосов за какое-либо значение.`
    );
  const disagreements = run.answer?.disagreements.length ?? 0;
  lines.push(
    disagreements
      ? `Зафиксировано расхождений: ${disagreements}. Разные значения с единицами сохранены; победитель по большинству дублирующих сайтов не выбран, противоречие не стёрто.`
      : "Явных расхождений в доступных фрагментах не зафиксировано; это не означает их отсутствия."
  );
  lines.push(
    "Сопоставление значений здесь — структурная эвристика по числу, единице и доверенному снимку, а не семантическое доказательство истинности.",
    ""
  );
  const view = researchSnapshotView(run);
  lines.push("", "## Снимки источников", "");
  lines.push(
    view.snapshots.length
      ? view.snapshots
          .map(
            (snapshot) =>
              `${snapshot.id}: дайджест ${snapshot.digest}…, получен ${snapshot.checked_at}. Ссылки отчёта относятся к этому снимку, а не к «странице вообще».`
          )
          .join("\n")
      : "Снимки с дайджестом отсутствуют (например, запуск без чтения). Ссылки не привязаны к версии содержимого."
  );
  lines.push("");
  lines.push("## Границы исследования", "");
  lines.push(
    `Прочитано ${view.read_count} из ${view.candidate_count} кандидатов (лимит ${view.max_sources}); попыток ${view.attempts} из ${view.max_attempts}. ` +
      (view.truncated_by_limits
        ? "Достигнут предел просмотра: исследование ограничено и НЕ охватывает все найденные источники; обрыв не означает, что остальные согласны."
        : "Все найденные кандидаты рассмотрены в пределах лимита; полнота поиска всё равно не гарантируется.")
  );
  lines.push("");
  lines.push("## Противоречия (значения и единицы)", "");
  lines.push(
    view.contradictions.length
      ? view.contradictions.map((text, index) => `${index + 1}. ${safeMarkdown(text)}`).join("\n")
      : "Явных расхождений в доступных фрагментах не зафиксировано; это не означает их отсутствия."
  );
  lines.push(
    "Разные значения сохранены как есть: победитель не выбран, единицы не нормализованы, совпадение токенов не считается доказательством.",
    ""
  );
  lines.push(
    "",
    "## Ограничения",
    "",
    `Прочитано страниц: ${run.sources.filter((s) => s.status === "read").length} из ${run.candidates.length} кандидатов (проверено адресов: ${view.checked_count}); максимум ${researchRunProfile(run).maxSources} прочитанных страниц. Источники могли измениться после даты проверки. Закрытый контент, авторизация и CAPTCHA не обходились.`,
    ""
  );
  return lines.join("\n");
}

export function escapeResearchHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function researchHtml(run: ResearchRun, documents?: ResearchDocumentEvidence): string {
  const sources = run.sources.filter(
    (source) => source.status === "read" && source.passages.length
  );
  const h = escapeResearchHtml;
  const claimHtml = (claim: ResearchClaim, disagreement = false) =>
    `<li><strong>${h(RESEARCH_CLAIM_LABELS[researchClaimKind(claim, run.sources, disagreement)])}</strong> · ${h(claim.text)} ${claim.citations
      .map((cite) => {
        const excerpt = researchEvidence(run).find(
          (item) => item.source_id === cite.source_id && item.excerpt_id === cite.excerpt_id
        );
        return excerpt
          ? `<a href="#excerpt-${h(cite.source_id)}-${h(cite.excerpt_id)}">[${h(cite.source_id)}:${h(cite.excerpt_id)}]</a>`
          : "";
      })
      .join(" ")}</li>`;
  const structuredReportHtml =
    run.search_mode === "deep_research"
      ? (() => {
          const sections = structuredResearchReport(run);
          return `<section aria-label="Структурированный отчёт"><h2>Структурированный отчёт</h2><nav aria-label="Оглавление"><h3>Оглавление</h3><ol>${sections.map((section) => `<li><a href="#report-${section.id}">${h(section.title)}</a></li>`).join("")}</ol></nav>${sections.map((section) => `<section id="report-${section.id}"><h3>${h(section.title)}</h3><ul>${section.items.map((item) => `<li>${h(item.text)} ${item.references.map((ref) => `<a href="#excerpt-${h(ref.replace(":", "-"))}">${h(ref)}</a>`).join(" ")}</li>`).join("")}</ul></section>`).join("")}</section>`;
        })()
      : "";
  const answerHtml = run.answer
    ? `<h2>Синтез модели по прочитанным источникам</h2><ul>${run.answer.summary.map((claim) => claimHtml(claim)).join("")}</ul><h2>Расхождения</h2>${run.answer.disagreements.length ? `<ul>${run.answer.disagreements.map((claim) => claimHtml(claim, true)).join("")}</ul>` : "<p>Не выявлены в полученных выдержках.</p>"}<h2>Недостаточно данных</h2><ul>${run.answer.gaps.map((gap) => `<li>${h(gap)}</li>`).join("")}</ul>${run.answer.follow_up_questions?.length ? `<h2>Вопросы для уточнения</h2><ul>${run.answer.follow_up_questions.map((question) => `<li>${h(question)}</li>`).join("")}</ul>` : ""}`
    : "";
  const visuals = parseResearchVisuals(run.answer?.visuals, researchEvidence(run));
  const visualHtml = visuals.length
    ? "<h2>Числовые данные из выдержек</h2><p>Буквальное соответствие цитате не означает независимую проверку истинности или сопоставимости.</p>" +
      visuals
        .map((chart) => {
          const min = Math.min(0, ...chart.points.map((point) => point.value));
          const max = Math.max(0, ...chart.points.map((point) => point.value));
          const span = max - min || 1;
          const x = (n: number) => 110 + ((n - min) / span) * 340;
          const height = chart.points.length * 38 + 32;
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 ${height}" role="img" aria-label="${h(chart.title)}" style="width:100%;height:auto"><line x1="${x(0)}" x2="${x(0)}" y1="0" y2="${height}" stroke="currentColor" opacity=".3"/>${chart.points.map((point, i) => `<text x="0" y="${i * 38 + 21}" font-size="12">${h(point.label.slice(0, 14))}</text><rect x="${Math.min(x(0), x(point.value))}" y="${i * 38 + 5}" width="${Math.abs(x(point.value) - x(0))}" height="22" rx="3" fill="#5379af"/><text x="460" y="${i * 38 + 21}" font-size="12">${point.value}</text>`).join("")}</svg>`;
          return `<section><h3>${h(chart.title)} (${h(chart.unit)})</h3>${svg}<table><thead><tr><th>Показатель</th><th>Значение</th><th>Выдержка</th></tr></thead><tbody>${chart.points.map((point) => `<tr><td>${h(point.label)}</td><td>${point.value} ${h(chart.unit)}</td><td><a href="#excerpt-${h(point.source_id)}-${h(point.excerpt_id)}">${h(point.source_id)}:${h(point.excerpt_id)}</a> ${h(point.quote)}</td></tr>`).join("")}</tbody></table></section>`;
        })
        .join("")
    : "";
  const receipts = citedExcerptReceipts(run);
  const receiptsHtml = receipts.length
    ? `<h2>Квитанции источников</h2><ul>${receipts
        .map(
          ({ source_id, excerpt_id, url, checked_at, content_digest, excerpt_sha256 }) =>
            `<li>${h(source_id)}:${h(excerpt_id)} · <a href="${h(url)}" rel="noopener noreferrer">${h(url)}</a> · ${h(checked_at)}` +
            (content_digest ? ` · SHA-256 снимка <code>${h(content_digest)}</code>` : "") +
            ` · SHA-256 выдержки <code>${h(excerpt_sha256)}</code></li>`
        )
        .join("")}</ul>`
    : "";
  const view = researchSnapshotView(run);
  const scopeHtml = run.scope
    ? `<h2>Настройки поиска</h2><ul>${researchScopeSummary(run.scope)
        .map((line) => `<li>${h(line)}</li>`)
        .join("")}</ul>`
    : "";
  const planHtml = run.planned_queries?.length
    ? `<h2>Утверждённый план поиска</h2><ol>${run.planned_queries.map((query) => `<li>${h(query)} — ${run.search_queries?.includes(query) ? "выполнен" : "не выполнен"}</li>`).join("")}</ol><p>Лимиты могут остановить поиск до завершения плана.</p>`
    : "";
  const coverageHtml =
    run.search_mode && run.search_mode !== "search"
      ? `<h2>Лексический охват аспектов</h2><ul>${researchCoverage(run)
          .map(
            (row) =>
              `<li>${h(row.label)}: ${h(COVERAGE_LABELS[row.state])} (${row.matched}/${row.total}); ${h(row.references.map((ref) => ref.sourceId + ":" + ref.excerptId).join(", ") || "нет выдержек")}</li>`
          )
          .join("")}</ul><p>Совпадение терминов не подтверждает факты или полноту исследования.</p>`
      : "";
  const sourceReviewHtml =
    run.search_mode && run.search_mode !== "search"
      ? `<h2>Проверка происхождения и сходства источников</h2><ul>${sourceReviewLines(
          reviewResearchSources(run.sources)
        )
          .map((line) => `<li>${h(line)}</li>`)
          .join("")}</ul>`
      : "";
  const claimAuditHtml =
    run.search_mode === "deep_research" && run.answer
      ? `<h2>Аудит выводов и свидетельств</h2><p>${h(CLAIM_AUDIT_NOTICE)}</p><ol>${auditResearchClaims(
          run.sources,
          run.answer
        )
          .map((row) => {
            const link = (ref: string) =>
              `<a href="#excerpt-${h(ref.replace(":", "-"))}">${h(ref)}</a>`;
            return `<li><strong>${h(row.id)}</strong> · ${h(row.text)}<p>${h(claimAuditDetail(row))}</p><p>${row.references.map(link).join(" ") || "Нет доступных ссылок."}</p>${row.conflicts.length ? `<ul>${row.conflicts.map((pair) => `<li>Возможное расхождение: ${link(pair.cited)} / ${link(pair.other)}</li>`).join("")}</ul><p>Показано ${row.conflicts.length} из ${row.conflictCount} пар.</p>` : ""}</li>`;
          })
          .join("")}</ol>`
      : "";
  const queryHtml = run.search_queries?.length
    ? `<h2>Выполненные запросы</h2><ol>${run.search_queries.map((query) => `<li>${h(query)}</li>`).join("")}</ol>`
    : "";
  const snapshotHtml = `<h2>Снимки источников</h2>${view.snapshots.length ? `<ul>${view.snapshots.map((s) => `<li>${h(s.id)}: дайджест ${h(s.digest)}…, получен ${h(s.checked_at)}</li>`).join("")}</ul>` : "<p>Снимки с дайджестом отсутствуют.</p>"}<h2>Границы исследования</h2><p>Прочитано ${view.read_count} из ${view.candidate_count} кандидатов (лимит ${view.max_sources}); попыток ${view.attempts} из ${view.max_attempts}. ${view.truncated_by_limits ? "Достигнут предел просмотра: исследование ограничено и не охватывает все найденные источники." : "Все найденные кандидаты рассмотрены в пределах лимита."}</p><h2>Противоречия (значения и единицы)</h2>${view.contradictions.length ? `<ol>${view.contradictions.map((c) => `<li>${h(c)}</li>`).join("")}</ol>` : "<p>Явных расхождений не зафиксировано; это не означает их отсутствия.</p>"}<p>Разные значения сохранены как есть: победитель не выбран, единицы не нормализованы.</p>`;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Исследование — Kosmora</title><style>body{font:16px/1.65 system-ui,sans-serif;max-width:860px;margin:3rem auto;padding:0 1.5rem;color:#181818}blockquote{border-left:3px solid #999;padding-left:1rem;margin-left:0;white-space:pre-wrap}small{color:#555}a{color:inherit;overflow-wrap:anywhere}hr{border:0;border-top:1px solid #bbb}</style></head><body><h1>${h(run.question)}</h1><small>${h(run.updated_at)} · ${h(run.status)}</small>${run.parent_run_id ? `<p>Исходное исследование: ${h(run.parent_run_id)}.</p>` : ""}${structuredReportHtml}${scopeHtml}${planHtml}${queryHtml}${coverageHtml}${sourceReviewHtml}${answerHtml}${claimAuditHtml}${visualHtml}${receiptsHtml}${documents ? documentHtml(documents) : ""}<h2>Ответ по проверенным выдержкам</h2><p>Фрагменты прочитанных страниц. Модельный синтез не является независимой проверкой фактов.</p>${sources.length ? `<h2>Краткая сводка по источникам</h2><ol>${sources.map((source) => `<li>${h(source.passages[0]!.slice(0, 260))} <a href="${h(source.url)}" rel="noopener noreferrer">[S${run.sources.indexOf(source) + 1}:E1]</a></li>`).join("")}</ol><h2>Подтверждающие фрагменты</h2>` + sources.map((source) => `<section><h3>S${run.sources.indexOf(source) + 1}. ${h(source.title)}</h3>${source.passages.map((p, index) => `<p><strong>S${run.sources.indexOf(source) + 1}:E${index + 1}</strong></p><blockquote id="excerpt-S${run.sources.indexOf(source) + 1}-E${index + 1}">${h(p)}</blockquote>`).join("")}<p><a rel="noopener noreferrer" href="${h(source.url)}">Источник S${run.sources.indexOf(source) + 1}</a></p></section>`).join("") : "<p>Пригодных выдержек не найдено.</p>"}<hr><h2>Реестр источников</h2><ol>${run.sources.map((source, index) => `<li>S${index + 1}: <a rel="noopener noreferrer" href="${h(source.url)}">${h(source.title)}</a> — ${h(source.status)} (${h(source.checked_at)})${source.failure_reason ? ` — ${h(source.failure_reason)}` : ""}${source.content_digest ? ` — SHA-256 <code>${h(source.content_digest)}</code>` : ""}${source.duplicate_of ? ` — совпадает со снимком ${h(source.duplicate_of)}` : ""}${source.duplicate_in_parent ? ` — копия ${h(source.duplicate_in_parent.source_id)} из прежнего отчёта ${h(source.duplicate_in_parent.run_id)}` : ""}${source.origin ? ` — отметка владельца «${h(RESEARCH_ORIGIN_LABELS[source.origin.role])}»: ${h(source.origin.note)}` : ""}</li>`).join("")}</ol>${snapshotHtml}<p>Лимит: до ${researchRunProfile(run).maxSources} прочитанных страниц. Вход на сайты и обход ограничений не выполнялись.</p></body></html>`;
}
