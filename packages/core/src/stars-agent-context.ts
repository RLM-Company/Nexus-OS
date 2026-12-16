/** Stars agent context adapter — pure, deterministic, no second memory engine.
 *
 * It selects already-stored knowledge for one mission step and hands the
 * selected facts to Kosmora's existing `fitContextMemory` contract semantics.
 * Every item keeps its origin, access scope and freshness; revoked or expired
 * sources are refused before packing, never merely hidden in the prompt.
 */
import type { ContextMemoryBundle, ContextMemoryEvidence } from "@cosmora/contracts";

export type AgentScope = "personal" | "team" | "business" | "project";
export type AgentKnowledgeKind =
  "decision" | "constraint" | "fact" | "skill" | "style" | "correction" | "handoff";

export type KnowledgeOrigin = {
  owner_id: string;
  business_id?: string;
  project_id?: string;
  agent_id?: string;
  /** Stable source receipt id from the existing source/exclusion store. */
  source_id?: string;
  sha256?: string;
  /** Skill/correction provenance: owner_correction is inert until accepted. */
  provenance?: "owner" | "owner_correction" | "document" | "research" | "chat";
  accepted?: boolean;
};

export type AgentKnowledge = {
  id: string;
  scope: AgentScope;
  kind: AgentKnowledgeKind;
  text: string;
  title: string;
  origin: KnowledgeOrigin;
  version: number;
  updated_at: string;
  priority?: boolean;
  expires_at?: string | null;
  /** True once the underlying source was deleted or its access was revoked. */
  revoked?: boolean;
  /** For `handoff`: which agent this continuation is for. */
  handoff_to?: string;
};

export type AgentContextRequest = {
  agent_id: string;
  owner_id: string;
  business_id: string;
  project_id: string;
  step: string;
  query: string;
  max_bytes: number;
  /** Only these scope kinds may be used for this step. Personal knowledge is
   * never merged into team/business knowledge automatically. */
  allowed_scopes: readonly AgentScope[];
  /** Replacement agent may read a handoff addressed to it. */
  replacing_agent_id?: string;
  now?: string;
};

export type AgentContextBundle = {
  format: "kosmora.stars-agent-context.v1";
  target: { agent_id: string; business_id: string; project_id: string; step: string };
  items: AgentKnowledge[];
  /** Evidence view compatible with the existing memory bundle contract. */
  evidence: ContextMemoryEvidence[];
  bytes: number;
  budget_bytes: number;
  omitted: number;
  /** Rejected because of scope/ownership/isolation, not because of size. */
  denied: number;
  /** Refused because the underlying source was revoked/deleted. */
  revoked_refused: number;
  /** Requirement fingerprint: same constraints must survive restart/replacement. */
  requirements_sha256: string;
  handoff_included: boolean;
} & Pick<ContextMemoryBundle, "priority_omitted" | "retrieval" | "answer_evidence">;

const utf8 = new TextEncoder();
export class AgentContextError extends Error {
  constructor(readonly code: "INVALID_REQUEST" | "ISOLATION_VIOLATION" | "REQUIREMENT_LOST") {
    super(code);
  }
}

const scopeRank: Record<AgentScope, number> = {
  personal: 0,
  team: 1,
  business: 2,
  project: 3
};

/** Deterministic two-project isolation proof: project-scoped and personal
 * items must never cross. Team/business knowledge is intentionally shared
 * across projects of the same owner, so identical ids there are not a leak. */
export function assertTwoProjectsIsolated(a: AgentContextBundle, b: AgentContextBundle): void {
  const privateIds = (bundle: AgentContextBundle) =>
    new Set(
      bundle.items
        .filter((item) => item.scope === "project" || item.scope === "personal")
        .map((item) => item.id)
    );
  const left = privateIds(a);
  const right = privateIds(b);
  for (const id of right) if (left.has(id)) throw new AgentContextError("ISOLATION_VIOLATION");
  if (a.target.project_id === b.target.project_id)
    throw new AgentContextError("ISOLATION_VIOLATION");
}

/** Requirements are the invariant constraints/decisions of a mission. Fingerprint
 * them by id+version+text only — source wording and property order cannot leak. */
export function requirementsFingerprint(items: readonly AgentKnowledge[]): string {
  const required = items
    .filter((item) => item.kind === "decision" || item.kind === "constraint")
    .map((item) => [item.id, item.version, item.text] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  // Node-free stable hash (FNV-1a), sufficient for provenance, not cryptography.
  let hash = 0x811c9dc5;
  const input = JSON.stringify(required);
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function permitted(item: AgentKnowledge, request: AgentContextRequest): boolean {
  if (!request.allowed_scopes.includes(item.scope)) return false;
  if (item.origin.owner_id !== request.owner_id) return false;
  // Team and personal context may be shared within a business, never across
  // an explicit foreign business boundary.
  if (item.origin.business_id && item.origin.business_id !== request.business_id) return false;
  if (item.scope === "business" && item.origin.business_id !== request.business_id) return false;
  if (item.scope === "project" && item.origin.project_id !== request.project_id) return false;
  if (item.scope === "personal" && item.origin.agent_id !== request.agent_id) return false;
  if (item.kind === "correction" && (!item.origin.accepted || item.origin.provenance !== "owner"))
    return false;
  if (
    item.kind === "skill" &&
    item.origin.provenance === "owner_correction" &&
    !item.origin.accepted
  )
    return false;
  if (item.kind === "handoff") {
    if (
      !item.handoff_to ||
      item.handoff_to !== request.agent_id ||
      item.handoff_to !== request.replacing_agent_id
    )
      return false;
  }
  if (item.revoked) return false;
  if (
    item.expires_at &&
    Date.parse(item.expires_at) <= Date.parse(request.now ?? new Date().toISOString())
  )
    return false;
  return true;
}

/** Build the step package. Mandatory constraints/decisions always win over
 * optional facts; the byte budget applies only to the optional tail. */
export function buildAgentContext(
  knowledge: readonly AgentKnowledge[],
  request: AgentContextRequest
): AgentContextBundle {
  if (
    !request.agent_id ||
    !request.owner_id ||
    !request.business_id ||
    !request.project_id ||
    !request.step ||
    !Number.isSafeInteger(request.max_bytes) ||
    request.max_bytes < 256 ||
    !request.allowed_scopes.length ||
    (request.allowed_scopes.includes("personal") && !request.agent_id)
  )
    throw new AgentContextError("INVALID_REQUEST");

  let denied = 0;
  let revokedRefused = 0;
  const candidates: AgentKnowledge[] = [];
  for (const item of knowledge) {
    if (item.revoked) {
      revokedRefused++;
      continue;
    }
    if (permitted(item, request)) candidates.push(item);
    else denied++;
  }

  // Ownership/scope first, then freshness, then stable id for determinism.
  const sorted = [...candidates].sort(
    (a, b) =>
      Number(Boolean(b.priority || b.kind === "constraint")) -
        Number(Boolean(a.priority || a.kind === "constraint")) ||
      scopeRank[b.scope] - scopeRank[a.scope] ||
      (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );

  const mandatory = sorted.filter((item) => item.priority || item.kind === "constraint");
  const optional = sorted.filter((item) => !mandatory.includes(item));
  const selected = [...mandatory];
  let omitted = 0;
  for (const item of optional) {
    const candidateBytes = utf8.encode(JSON.stringify({ items: [...selected, item] })).length;
    if (candidateBytes <= request.max_bytes) selected.push(item);
    else omitted++;
  }
  // A mandatory item that cannot fit is not silently dropped: the caller must
  // enlarge the budget, never weaken the requirement.
  const bytes = utf8.encode(JSON.stringify({ items: selected })).length;
  if (bytes > request.max_bytes) throw new AgentContextError("REQUIREMENT_LOST");

  const evidence: ContextMemoryEvidence[] = selected.map((item) => ({
    reference: item.id,
    kind: "memory",
    text: item.text,
    title: item.title,
    source: item.origin.source_id
      ? {
          kind: "chat_message",
          message_id: item.origin.source_id,
          chat_id: "",
          project_id: item.origin.project_id ?? null,
          role: "assistant",
          quote: "",
          sha256: item.origin.sha256 ?? "0".repeat(64)
        }
      : null,
    memory_kind: item.kind === "decision" || item.kind === "constraint" ? "decision" : "fact",
    version: item.version,
    excerpt_only: true,
    priority: item.priority || item.kind === "constraint"
  }));

  return {
    format: "kosmora.stars-agent-context.v1",
    target: {
      agent_id: request.agent_id,
      business_id: request.business_id,
      project_id: request.project_id,
      step: request.step
    },
    items: selected,
    evidence,
    bytes,
    budget_bytes: request.max_bytes,
    omitted,
    denied,
    revoked_refused: revokedRefused,
    requirements_sha256: requirementsFingerprint(selected),
    handoff_included: selected.some((item) => item.kind === "handoff"),
    priority_omitted: 0,
    retrieval: "hybrid",
    answer_evidence: selected.length ? "matched" : "absent"
  };
}
