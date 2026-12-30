import type { WorkDagNode } from "@cosmora/contracts";

type Method = NonNullable<WorkDagNode["attempts"][number]["repair_method"]>;

// The reviewer is untrusted. Only a fixed strategy ID and fixed instructions
// are selected here. The original feedback stays inside its own task.
const guidance: Record<Method, string> = {
  recalculate:
    "Recompute totals independently from available inputs. Check units, currency and rounding. Do not invent missing amounts.",
  verify_sources:
    "Rebuild the claim-to-source mapping from authorized evidence. Remove unsupported claims and flag missing evidence.",
  validate_structure:
    "Rebuild the output to the required schema. Check field names, types and structure before returning it.",
  check_coverage:
    "Map each required item to its output. Restore omissions only when supported and mark any remaining gaps.",
  rebuild:
    "Derive a fresh result from the original goal and allowed evidence. Check each constraint independently."
};
const rules: readonly [Method, RegExp][] = [
  [
    "verify_sources",
    /(?:^|[^\p{L}])(?:источник|цитат|ссыл(?:к|ок)|доказатель)|\b(?:citations?|sources?|references?|unsupported (?:claims?|facts?)|evidence)\b/u
  ],
  [
    "recalculate",
    /(?:^|[^\p{L}])(?:сумм|арифмет|округл[её]н|валют|подсч[её]т|расч[её]т|пересчит|пересч[её]т)|\b(?:totals?|currency|rounding|arithmetic|calculations?|recalculate)\b/u
  ],
  [
    "validate_structure",
    /(?:^|[^\p{L}])(?:формат|схем|столбц|столбец|колонк)|\b(?:json|csv|schema|columns?|format|syntax)\b/u
  ],
  [
    "check_coverage",
    /(?:^|[^\p{L}])(?:пропущ|не хват|отсутств|неполн|добавь)|\b(?:missing|coverage|omitted|incomplete)\b/u
  ]
];
export function correctionPlan(reason: string) {
  const text = reason.normalize("NFKC").toLowerCase();
  const method = rules.find(([, pattern]) => pattern.test(text))?.[0] ?? "rebuild";
  return { method, check: guidance[method] };
}

// Only one automated correction is permitted per DAG. A later manual retry
// cannot change what the critic observed in that correction.
export function correctionOutcome(node: WorkDagNode) {
  const corrected = node.attempts.find((a) => a.repair && a.repair_method);
  if (!corrected?.repair_method || !Object.hasOwn(guidance, corrected.repair_method)) return;
  const method = corrected.repair_method;
  const attempt = corrected.number;
  if (corrected !== node.attempts.at(-1))
    return { method, attempt, outcome: corrected.repair_outcome ?? ("unconfirmed" as const) };
  const verdict = node.result?.review?.verdict;
  if (
    node.status === "completed" &&
    verdict === "PASS" &&
    node.artifacts.some((a) => a.published && a.work_id === corrected.work_id)
  )
    return { method, attempt, outcome: "critic_pass" as const };
  if (node.status === "failed" && node.blocked_reason === "CRITIC_REJECTED" && verdict === "FAIL")
    return { method, attempt, outcome: "critic_rejected" as const };
  if (node.status === "running" || node.status === "blocked")
    return { method, attempt, outcome: "pending" as const };
  return { method, attempt, outcome: "unconfirmed" as const };
}
