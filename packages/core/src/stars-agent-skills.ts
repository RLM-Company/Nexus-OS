/** Stars adapter for existing Kosmora skills, personal instructions and
 * corrections. It does not invent a second skill store: it takes existing
 * snapshots, resolves conflicts with the canonical precedence and binds only
 * accepted rules to a mission step. Style is measured, not asserted. */
import {
  CHAT_SKILL_PRECEDENCE,
  type ChatSkillSnapshot,
  type SkillResultEvaluation
} from "@cosmora/contracts";
import { resolveSkillConflicts, type ResolvedSkill } from "./skill-conflict-resolution.js";
import { evaluateSkillResult } from "./skill-result-evaluation.js";

export type StarsSkillBinding = {
  skill_id: string;
  scope: NonNullable<ChatSkillSnapshot["scope"]>;
  name: string;
  instructions: string;
  /** Constraints from the mission always outrank any style rule. */
  suppressed: string[];
};

/** Bind owner/team/project/chat/task snapshots to one step. A skill that lost
 * conflict resolution is reported, never silently dropped. */
export function bindStarsSkills(
  snapshots: readonly ChatSkillSnapshot[],
  limits: { max_rules: number; max_bytes: number } = { max_rules: 5, max_bytes: 12_000 }
): StarsSkillBinding[] {
  if (!Number.isSafeInteger(limits.max_rules) || limits.max_rules < 1)
    throw Error("INVALID_SKILL_LIMIT");
  const resolved: ResolvedSkill[] = resolveSkillConflicts(snapshots);
  const selected: StarsSkillBinding[] = [];
  let bytes = 0;
  for (const rule of resolved) {
    if (selected.length >= limits.max_rules) break;
    const candidateBytes = Buffer.byteLength(rule.rule.instructions, "utf8");
    if (bytes + candidateBytes > limits.max_bytes) continue;
    selected.push({
      skill_id: rule.rule.skill_id,
      scope: rule.scope,
      name: rule.rule.name,
      instructions: rule.rule.instructions,
      suppressed: rule.suppressed.map((item) => `${item.skill_id}@${item.scope ?? "owner"}`)
    });
    bytes += candidateBytes;
  }
  return selected;
}

/** Deterministic style/structure check for a step result. Does not claim that
 * the answer is truthful or that weights were trained. */
export function checkStarsStyle(
  evaluation: SkillResultEvaluation
): ReturnType<typeof evaluateSkillResult> {
  return evaluateSkillResult(evaluation);
}

export const skillScopeOrder = () => [...CHAT_SKILL_PRECEDENCE];
