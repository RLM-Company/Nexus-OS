/** Local workload estimate, not model confidence, factual verification or authority. */
export type ReasoningEffort = "low" | "medium" | "high";
export type ReasoningSignal =
  | "short_request"
  | "multiple_steps"
  | "long_brief"
  | "analysis"
  | "verification"
  | "attachments"
  | "code";
export interface ReasoningPlan {
  effort: ReasoningEffort;
  signals: ReasoningSignal[];
  selfCheck: boolean;
}

export function estimateReasoningPlan(subject: {
  content: string;
  attachments?: readonly unknown[] | undefined;
}): ReasoningPlan {
  // Bound inspection of unusually long inputs; the original request is never shortened.
  const text =
    subject.content.length > 24000
      ? subject.content.slice(0, 12000) + "\n" + subject.content.slice(-12000)
      : subject.content;
  const normalized = text.normalize("NFKC").toLowerCase().trim();
  const signals: ReasoningSignal[] = [];
  let score = 0;
  const mark = (signal: ReasoningSignal, weight: number) => {
    signals.push(signal);
    score += weight;
  };
  if (subject.content.length >= 1000) mark("long_brief", 2);
  if (subject.content.length >= 4000) score += 1;
  const steps = [...text.matchAll(/^\s*(?:\d{1,2}[.)]|[-*])\s+\S/gmu)].length;
  if (steps >= 3) mark("multiple_steps", 3);
  else if (steps === 2) mark("multiple_steps", 1);
  if (
    /сравн|проанализ|исслед|обосну|докаж|выведи|теорем|архитектур|рефактор|\b(?:analy[sz]e|compare|prove|derive|research|architecture|refactor)\b/iu.test(
      normalized
    )
  )
    mark("analysis", 3);
  if (
    /проверь|перепроверь|верифиц|найди (?:ошиб|противореч)|провер(?:ка|ить) (?:факт|расч[её]т)|\b(?:verify|validate|audit|fact.check|find errors|debug)\b/iu.test(
      normalized
    )
  )
    mark("verification", 3);
  if (
    /\x60{3}|~{3}|\b(?:stack trace|typescript|python|sql|exception)\b|исходный код|репозитор/iu.test(
      text
    )
  )
    mark("code", 1);
  if (subject.attachments?.length) mark("attachments", 2);
  const clearlySimple =
    !signals.length &&
    normalized.length <= 160 &&
    /^(?:(?:привет|здравствуй(?:те)?|спасибо|благодарю|hi|hello|thanks|thank you)[!. ]*|(?:переведи|translate)\s+[^\n]+|(?:сколько будет|what is)\s+\d+\s*[+−*-]\s*\d+[? .]*)$/iu.test(
      normalized
    );
  if (clearlySimple) mark("short_request", 0);
  const effort: ReasoningEffort = score >= 3 ? "high" : clearlySimple ? "low" : "medium";
  return { effort, signals, selfCheck: score >= 3 };
}

/** This is an instruction for the same inference, not an independent reviewer. */
export const REASONING_SELF_CHECK =
  "For this complex request, identify required deliverables and constraints, break down dependencies as useful, then check the draft for missing requirements, contradictory claims, arithmetic/units and unsupported conclusions before answering. Preserve the requested format. Distinguish tool-verified evidence from inference; do not claim independent verification, new permissions or actions not performed. When a claim conflicts with current evidence or an explicit user correction, revise the claim and any dependent calculations; if already stated to the user, acknowledge the correction clearly. Preserve unresolved disagreements and say what evidence is missing. Do not silently replace exact source quotes or fabricate citations. An attempted action, queued request or partial result is not completed work. If the check cannot establish a fact, qualify it rather than inventing certainty. Provide the result and relevant concise justification, not hidden reasoning.";
