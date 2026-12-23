/**
 * #06 Stars initiative leaf.
 *
 * Decides whether a proactive Stars action (reminder / suggestion / internal
 * dialog start) may be proposed. It is a pure gate: no model call, no external
 * action, no notification. External actions still require the existing
 * confirmation gate and real permissions owned by #3/policy-engine.
 *
 * Settings are an explicit `CompanionPreferences`-shaped object supplied by
 * the caller; this leaf never infers permission from a message, role or owner
 * id embedded in content. A disabled initiative always yields `deny`.
 */
import type { CompanionPreferences } from "@cosmora/contracts";

export type InitiativeProposalKind = "reminder" | "suggestion" | "internal_dialog";

export type InitiativeProposal = {
  id: string;
  kind: InitiativeProposalKind;
  mission_id: string | null;
  project_id: string | null;
  reason: string;
  /** Human-readable proposal only. No external recipient, URL or tool call. */
  text: string;
};

export type InitiativeDecision =
  { allowed: true; proposal: InitiativeProposal } | { allowed: false; reason: string };

const DEFAULT_LIMITS = { max_per_day: 3, min_gap_minutes: 30 };

/** Stable proposal id: repeated evaluation of the same trigger yields the same id. */
export function initiativeProposalId(
  kind: InitiativeProposalKind,
  sourceId: string,
  at: string
): string {
  return `initiative:${kind}:${sourceId}:${at}`;
}

/**
 * Gate one proposal. `existing` contains prior emissions in chronological
 * order. Include the latest one even if it fell on the previous local day.
 */
export function decideInitiativeProposal(
  preferences: CompanionPreferences | null | undefined,
  proposal: InitiativeProposal,
  existing: readonly { kind: InitiativeProposalKind; emitted_at: string }[],
  nowIso: string
): InitiativeDecision {
  if (!preferences || preferences.enabled !== true)
    return { allowed: false, reason: "initiative_disabled" };
  const quiet = preferences.quiet_hours;
  if (quiet) {
    const timeZone = quiet.timezone || "UTC";
    const parts = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone
    }).format(new Date(nowIso));
    const start = quiet.start;
    const end = quiet.end;
    // Quiet hours may span midnight (23:00–07:00).
    const inQuiet = start <= end ? parts >= start && parts < end : parts >= start || parts < end;
    if (start !== end && inQuiet) return { allowed: false, reason: "quiet_hours" };
  }
  const clock = new Intl.DateTimeFormat("en-CA", {
    timeZone: quiet?.timezone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const today = clock.format(new Date(nowIso));
  const emittedToday = existing.filter((item) => clock.format(new Date(item.emitted_at)) === today);
  const cap = Number.isFinite(preferences.max_proactive_per_day)
    ? preferences.max_proactive_per_day
    : DEFAULT_LIMITS.max_per_day;
  if (emittedToday.length >= cap) return { allowed: false, reason: "daily_cap" };
  const gap = Number.isFinite(preferences.min_gap_minutes)
    ? preferences.min_gap_minutes
    : DEFAULT_LIMITS.min_gap_minutes;
  const last = existing.at(-1);
  if (last) {
    const deltaMs = new Date(nowIso).getTime() - new Date(last.emitted_at).getTime();
    if (Number.isFinite(deltaMs) && deltaMs < gap * 60_000)
      return { allowed: false, reason: "min_gap" };
  }
  if (preferences.suppress_when_active && proposal.mission_id) {
    // An active mission is represented by an existing proposal with the same
    // mission id within the current day; the caller supplies that snapshot.
    if (
      emittedToday.some(
        (item) => (item as { mission_id?: string }).mission_id === proposal.mission_id
      )
    )
      return { allowed: false, reason: "suppress_when_active" };
  }
  if (
    proposal.kind === "reminder" &&
    preferences.backoff_after_unanswered > 0 &&
    emittedToday.some((item) => item.kind === "reminder")
  )
    return { allowed: false, reason: "non_response_backoff" };
  return { allowed: true, proposal };
}
