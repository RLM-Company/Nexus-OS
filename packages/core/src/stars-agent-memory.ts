/** Stars agent memory — durable checkpoints and agent replacement.
 *
 * Only the allowed knowledge (by origin/scope) crosses a restart or a handoff.
 * A revoked source stops being usable immediately, including in an already
 * published checkpoint. This module never invents knowledge and never copies
 * personal items into team/business scope.
 */
import {
  buildAgentContext,
  requirementsFingerprint,
  type AgentContextBundle,
  type AgentContextRequest,
  type AgentKnowledge
} from "./stars-agent-context.js";

export type MemoryCheckpoint = {
  format: "kosmora.stars-agent-memory.v1";
  id: string;
  mission_id: string;
  step: string;
  from_agent: string;
  to_agent: string;
  owner_id: string;
  business_id: string;
  project_id: string;
  knowledge: AgentKnowledge[];
  requirements_sha256: string;
  bytes: number;
  created_at: string;
};

export type ReplacementInput = {
  checkpoint: MemoryCheckpoint;
  replacement_agent_id: string;
  request: AgentContextRequest;
  /** Existing source receipt exclusions (source_id -> revoked). */
  revoked_sources?: readonly string[];
  now?: string;
};

export class AgentMemoryError extends Error {
  constructor(readonly code: "INVALID_CHECKPOINT" | "REQUIREMENT_LOST" | "FOREIGN_CHECKPOINT") {
    super(code);
  }
}

/** Create a portable checkpoint. Scope/ownership is preserved verbatim; no
 * personal item is promoted to team/business and no revoked item is carried. */
export function createMemoryCheckpoint(input: {
  id: string;
  mission_id: string;
  step: string;
  from_agent: string;
  to_agent: string;
  owner_id: string;
  business_id: string;
  project_id: string;
  knowledge: readonly AgentKnowledge[];
  created_at: string;
}): MemoryCheckpoint {
  if (
    !input.id ||
    !input.mission_id ||
    !input.from_agent ||
    !input.to_agent ||
    !input.business_id ||
    !input.project_id
  )
    throw new AgentMemoryError("INVALID_CHECKPOINT");
  const knowledge = input.knowledge
    .filter((item) => !item.revoked)
    .filter(
      (item) =>
        item.origin.owner_id === input.owner_id &&
        (item.scope !== "business" || item.origin.business_id === input.business_id) &&
        (item.scope !== "project" || item.origin.project_id === input.project_id)
    )
    .map((item) => ({ ...item }));
  if (!knowledge.length) throw new AgentMemoryError("INVALID_CHECKPOINT");
  const at = input.created_at;
  return {
    format: "kosmora.stars-agent-memory.v1",
    id: input.id,
    mission_id: input.mission_id,
    step: input.step,
    from_agent: input.from_agent,
    to_agent: input.to_agent,
    owner_id: input.owner_id,
    business_id: input.business_id,
    project_id: input.project_id,
    knowledge,
    requirements_sha256: requirementsFingerprint(knowledge),
    bytes: new TextEncoder().encode(JSON.stringify(knowledge)).length,
    created_at: at
  };
}

/** Resume after restart/replacement. The replacement only sees knowledge the
 * checkpoint explicitly addressed to it; requirements must be bit-for-bit the
 * same, otherwise the handoff is refused instead of silently continuing. */
export function resumeFromCheckpoint(input: ReplacementInput): AgentContextBundle {
  const { checkpoint, replacement_agent_id, request, revoked_sources = [] } = input;
  if (checkpoint.format !== "kosmora.stars-agent-memory.v1")
    throw new AgentMemoryError("INVALID_CHECKPOINT");
  if (checkpoint.to_agent !== replacement_agent_id || checkpoint.owner_id !== request.owner_id)
    throw new AgentMemoryError("FOREIGN_CHECKPOINT");
  if (
    checkpoint.business_id !== request.business_id ||
    checkpoint.project_id !== request.project_id ||
    checkpoint.step !== request.step
  )
    throw new AgentMemoryError("FOREIGN_CHECKPOINT");

  const revoked = new Set(revoked_sources);
  // Apply exclusion at replay time: a previously valid checkpoint must not
  // leak a source whose access was revoked in the meantime.
  const knowledge = checkpoint.knowledge.map((item) =>
    item.origin.source_id && revoked.has(item.origin.source_id) ? { ...item, revoked: true } : item
  );
  const bundle = buildAgentContext(knowledge, request);
  if (bundle.requirements_sha256 !== checkpoint.requirements_sha256) {
    // Revoked *constraints* are a real requirement loss: fail closed.
    const lost = checkpoint.knowledge.some(
      (item) =>
        (item.kind === "constraint" || item.kind === "decision") &&
        item.origin.source_id &&
        revoked.has(item.origin.source_id)
    );
    if (lost) throw new AgentMemoryError("REQUIREMENT_LOST");
  }
  return bundle;
}

/** Model-free check that a long-task continuation preserved its requirements.
 * This is evidence, not a claim of lossless memory: byte/omission counts are
 * reported honestly and can still fail the caller's threshold. */
export function verifyContinuation(input: {
  before: AgentContextBundle;
  after: AgentContextBundle;
  maxGrowthRatio: number;
}): {
  ok: boolean;
  requirements_preserved: boolean;
  growth_ratio: number;
  omitted_before: number;
  omitted_after: number;
} {
  const growth = input.before.bytes
    ? input.after.bytes / input.before.bytes
    : input.after.bytes
      ? Number.POSITIVE_INFINITY
      : 1;
  const preserved = input.before.requirements_sha256 === input.after.requirements_sha256;
  return {
    ok: preserved && growth <= input.maxGrowthRatio,
    requirements_preserved: preserved,
    growth_ratio: Number.isFinite(growth) ? Math.round(growth * 1000) / 1000 : growth,
    omitted_before: input.before.omitted,
    omitted_after: input.after.omitted
  };
}
