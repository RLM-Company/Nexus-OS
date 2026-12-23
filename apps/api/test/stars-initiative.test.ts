import { describe, expect, it } from "vitest";
import type { CompanionPreferences } from "@cosmora/contracts";
import { decideInitiativeProposal, initiativeProposalId } from "../src/stars-initiative.js";

const at = "2026-12-08T14:00:00.000Z";
const enabled: CompanionPreferences = {
  enabled: true,
  frequency: "balanced",
  max_proactive_per_day: 3,
  min_gap_minutes: 30,
  quiet_hours: { start: "23:00", end: "07:00", timezone: "UTC" },
  suppress_when_active: true,
  backoff_after_unanswered: 1,
  allow_push: false,
  allow_telegram: false
};
const proposal = {
  id: "p-1",
  kind: "reminder" as const,
  mission_id: "m-1",
  project_id: "project-a",
  reason: "Deadline near",
  text: "Проверьте срок задачи."
};

describe("Stars initiative gate", () => {
  it("a fully disabled initiative never allows a proposal", () => {
    const decision = decideInitiativeProposal({ ...enabled, enabled: false }, proposal, [], at);
    expect(decision).toEqual({ allowed: false, reason: "initiative_disabled" });
    const noPreferences = decideInitiativeProposal(null, proposal, [], at);
    expect(noPreferences).toEqual({ allowed: false, reason: "initiative_disabled" });
  });

  it("allows a bounded reminder when enabled and quiet", () => {
    const decision = decideInitiativeProposal(enabled, proposal, [], at);
    expect(decision.allowed).toBe(true);
    if (decision.allowed) expect(decision.proposal.text).toBe("Проверьте срок задачи.");
  });

  it("honours quiet hours, daily cap and min gap", () => {
    expect(decideInitiativeProposal(enabled, proposal, [], "2026-12-08T23:30:00.000Z")).toEqual({
      allowed: false,
      reason: "quiet_hours"
    });
    const many = [
      { kind: "suggestion" as const, emitted_at: "2026-12-08T08:00:00.000Z" },
      { kind: "suggestion" as const, emitted_at: "2026-12-08T09:00:00.000Z" },
      { kind: "suggestion" as const, emitted_at: "2026-12-08T10:00:00.000Z" }
    ];
    expect(decideInitiativeProposal(enabled, proposal, many, at)).toEqual({
      allowed: false,
      reason: "daily_cap"
    });
    const recent = [{ kind: "suggestion" as const, emitted_at: "2026-12-08T13:45:00.000Z" }];
    expect(decideInitiativeProposal(enabled, proposal, recent, at)).toEqual({
      allowed: false,
      reason: "min_gap"
    });
  });

  it("uses a stable id so repeated evaluation cannot duplicate a proposal", () => {
    expect(initiativeProposalId("reminder", "event-1", at)).toBe(
      initiativeProposalId("reminder", "event-1", at)
    );
    expect(initiativeProposalId("reminder", "event-1", at)).not.toBe(
      initiativeProposalId("suggestion", "event-1", at)
    );
  });

  it("uses the owner's local calendar for the cap and elapsed time across midnight for the gap", () => {
    const prefs = {
      ...enabled,
      max_proactive_per_day: 1,
      quiet_hours: { start: "00:00", end: "00:00", timezone: "Europe/Moscow" }
    };
    const sent = (time: string) => [
      { kind: "suggestion" as const, emitted_at: "2026-12-08T" + time + ":00.000Z" }
    ];
    expect(
      decideInitiativeProposal(prefs, proposal, sent("23:55"), "2026-12-09T00:05:00.000Z")
    ).toEqual({ allowed: false, reason: "daily_cap" });
    expect(
      decideInitiativeProposal(prefs, proposal, sent("20:55"), "2026-12-08T21:05:00.000Z")
    ).toEqual({ allowed: false, reason: "min_gap" });
    expect(
      decideInitiativeProposal(prefs, proposal, sent("20:35"), "2026-12-08T21:05:00.000Z").allowed
    ).toBe(true);
  });
});
