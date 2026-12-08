/** Stars conference deliberation: a topic, a moderator, bounded participants,
 * explicit arguments for/against, objections with a weak point, and decisions
 * that can change only with a recorded basis. Facts, hypotheses and decisions
 * are separate. Follow-up tasks carry an idempotency key bound to the exact
 * decision so a replay cannot create a duplicate assignment.
 *
 * Pure and deterministic. No model call, no transport, no external effect. */
import { createHash } from "node:crypto";

export type DeliberationRole = "moderator" | "agent" | "observer";
export type DeliberationParticipant = {
  id: string;
  role: DeliberationRole;
  agent_id?: string;
};
export type DeliberationClaimKind = "fact" | "hypothesis" | "argument_for" | "argument_against";
export type DeliberationClaim = {
  id: string;
  participant_id: string;
  kind: DeliberationClaimKind;
  text: string;
  at: string;
};
export type DeliberationObjection = {
  id: string;
  participant_id: string;
  target_claim_id: string;
  weak_point: string;
  proposal: string;
  at: string;
};
export type DeliberationDecision = {
  id: string;
  text: string;
  basis: string;
  changed_from: string | null;
  decided_by: string;
  at: string;
};
export type DeliberationFollowUp = {
  idempotency_key: string;
  meeting_id: string;
  decision_id: string;
  target_agent: string;
  mission_id: string | null;
  node_id: string | null;
  task: string;
  created_at: string;
};
export type Deliberation = {
  format: "kosmora.stars-deliberation.v1";
  meeting_id: string;
  topic: string;
  moderator_id: string;
  participants: DeliberationParticipant[];
  claims: DeliberationClaim[];
  objections: DeliberationObjection[];
  decisions: DeliberationDecision[];
  followUps?: DeliberationFollowUp[];
  status: "open" | "concluded";
  digest: string;
};
export class DeliberationError extends Error {
  constructor(
    readonly code:
      | "INVALID_DELIBERATION"
      | "UNKNOWN_PARTICIPANT"
      | "MODERATOR_REQUIRED"
      | "NOT_MODERATOR"
      | "CLOSED"
      | "DUPLICATE"
  ) {
    super(code);
  }
}

const digestOf = (state: Omit<Deliberation, "digest">): string =>
  createHash("sha256")
    .update(
      JSON.stringify({
        meeting_id: state.meeting_id,
        topic: state.topic,
        moderator_id: state.moderator_id,
        participants: state.participants,
        claims: state.claims,
        objections: state.objections,
        decisions: state.decisions,
        status: state.status
      })
    )
    .digest("hex");

export function createDeliberation(input: {
  meeting_id: string;
  topic: string;
  moderator_id: string;
  participants: DeliberationParticipant[];
}): Deliberation {
  if (!input.meeting_id || !input.topic.trim() || !input.moderator_id)
    throw new DeliberationError("INVALID_DELIBERATION");
  const ids = new Set(input.participants.map((participant) => participant.id));
  if (ids.size !== input.participants.length || !ids.has(input.moderator_id))
    throw new DeliberationError("INVALID_DELIBERATION");
  if (input.participants.find((p) => p.id === input.moderator_id)?.role !== "moderator")
    throw new DeliberationError("MODERATOR_REQUIRED");
  const state: Omit<Deliberation, "digest"> = {
    format: "kosmora.stars-deliberation.v1",
    meeting_id: input.meeting_id,
    topic: input.topic.trim(),
    moderator_id: input.moderator_id,
    participants: input.participants.map((p) => ({ ...p })),
    claims: [],
    objections: [],
    decisions: [],
    status: "open"
  };
  return { ...state, digest: digestOf(state) };
}

const member = (state: Deliberation, id: string): DeliberationParticipant => {
  const found = state.participants.find((p) => p.id === id);
  if (!found) throw new DeliberationError("UNKNOWN_PARTICIPANT");
  return found;
};

const withDigest = (state: Omit<Deliberation, "digest">): Deliberation => ({
  ...state,
  digest: digestOf(state)
});

const bare = (state: Deliberation): Omit<Deliberation, "digest"> => {
  const { digest: _digest, ...rest } = state;
  void _digest;
  return rest;
};

export function addClaim(
  state: Deliberation,
  input: { participant_id: string; kind: DeliberationClaimKind; text: string; at: string }
): Deliberation {
  if (state.status !== "open") throw new DeliberationError("CLOSED");
  const participant = member(state, input.participant_id);
  if (participant.role === "observer") throw new DeliberationError("NOT_MODERATOR");
  const text = input.text.trim();
  if (!text) throw new DeliberationError("INVALID_DELIBERATION");
  const id = `claim-${createHash("sha256")
    .update(JSON.stringify([state.meeting_id, input.participant_id, text, input.at]))
    .digest("hex")
    .slice(0, 12)}`;
  if (state.claims.some((c) => c.id === id)) return state;
  return withDigest({
    ...bare(state),
    claims: [
      ...state.claims,
      { id, participant_id: input.participant_id, kind: input.kind, text, at: input.at }
    ]
  });
}

/** A substantive objection must name a target claim, a weak point and a proposal.
 * Agreement-only chatter is not a deliberation claim. */
export function addObjection(
  state: Deliberation,
  input: {
    participant_id: string;
    target_claim_id: string;
    weak_point: string;
    proposal: string;
    at: string;
  }
): Deliberation {
  if (state.status !== "open") throw new DeliberationError("CLOSED");
  const participant = member(state, input.participant_id);
  if (participant.role === "observer") throw new DeliberationError("NOT_MODERATOR");
  if (!state.claims.some((c) => c.id === input.target_claim_id))
    throw new DeliberationError("INVALID_DELIBERATION");
  if (!input.weak_point.trim() || !input.proposal.trim())
    throw new DeliberationError("INVALID_DELIBERATION");
  const id = `obj-${createHash("sha256")
    .update(
      JSON.stringify([
        state.meeting_id,
        input.participant_id,
        input.target_claim_id,
        input.weak_point,
        input.at
      ])
    )
    .digest("hex")
    .slice(0, 12)}`;
  if (state.objections.some((o) => o.id === id)) return state;
  return withDigest({
    ...bare(state),
    objections: [
      ...state.objections,
      {
        id,
        participant_id: input.participant_id,
        target_claim_id: input.target_claim_id,
        weak_point: input.weak_point.trim(),
        proposal: input.proposal.trim(),
        at: input.at
      }
    ]
  });
}

/** Only the moderator records a decision, and a changed decision must name
 * both the previous decision and the basis (an objection or claim id). */
export function decide(
  state: Deliberation,
  input: {
    moderator_id: string;
    text: string;
    basis: string;
    changed_from?: string | null;
    at: string;
  }
): Deliberation {
  if (state.status !== "open") throw new DeliberationError("CLOSED");
  if (input.moderator_id !== state.moderator_id) throw new DeliberationError("NOT_MODERATOR");
  const text = input.text.trim();
  const basis = input.basis.trim();
  if (!text || !basis) throw new DeliberationError("INVALID_DELIBERATION");
  const known = (id: string) =>
    state.claims.some((c) => c.id === id) || state.objections.some((o) => o.id === id);
  if (!basis.split(/[\s,;]+/u).every(known)) throw new DeliberationError("INVALID_DELIBERATION");
  const changed = input.changed_from ?? null;
  if (changed && !state.decisions.some((d) => d.id === changed))
    throw new DeliberationError("INVALID_DELIBERATION");
  const id = `dec-${createHash("sha256")
    .update(JSON.stringify([state.meeting_id, text, changed, state.decisions.length]))
    .digest("hex")
    .slice(0, 12)}`;
  if (state.decisions.some((d) => d.id === id)) return state;
  return withDigest({
    ...bare(state),
    decisions: [
      ...state.decisions,
      { id, text, basis, changed_from: changed, decided_by: input.moderator_id, at: input.at }
    ]
  });
}

export function conclude(state: Deliberation, moderatorId: string): Deliberation {
  if (state.status !== "open") throw new DeliberationError("CLOSED");
  if (moderatorId !== state.moderator_id) throw new DeliberationError("NOT_MODERATOR");
  return withDigest({ ...bare(state), status: "concluded" });
}

/** Follow-up tasks are built from a decision with a stable idempotency key.
 * A replay of the same decision for the same agent returns the same key. */
export function followUpTasks(
  state: Deliberation,
  input: {
    decision_id: string;
    target_agent: string;
    task: string;
    mission_id?: string | null;
    node_id?: string | null;
    created_at: string;
  }
): DeliberationFollowUp[] {
  const decision = state.decisions.find((d) => d.id === input.decision_id);
  if (!decision) throw new DeliberationError("INVALID_DELIBERATION");
  const target = member(state, input.target_agent);
  if (!target.agent_id || target.role === "observer")
    throw new DeliberationError("UNKNOWN_PARTICIPANT");
  const task = input.task.trim();
  if (!task) throw new DeliberationError("INVALID_DELIBERATION");
  const idempotency_key = `meeting:${state.meeting_id}:${decision.id}:${target.agent_id}:${createHash(
    "sha256"
  )
    .update(task)
    .digest("hex")
    .slice(0, 12)}`;
  return [
    {
      idempotency_key,
      meeting_id: state.meeting_id,
      decision_id: decision.id,
      target_agent: target.agent_id,
      mission_id: input.mission_id ?? null,
      node_id: input.node_id ?? null,
      task,
      created_at: input.created_at
    }
  ];
}
