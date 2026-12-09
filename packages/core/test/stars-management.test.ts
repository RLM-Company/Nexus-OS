import type { ManagementProposalInput, StarsOrganization } from "@cosmora/contracts";
import { describe, expect, it } from "vitest";
import { proposeOrganizationManagement } from "../src/stars-management.js";

const current = (): StarsOrganization => ({
  kind: "organization_draft_v1",
  team_scope: "org-draft-v1:management-test",
  version: 1,
  configuration: {
    name: "Holding",
    autonomy: "A5",
    departments: [],
    participants: [],
    assignments: []
  },
  changed_by: "owner",
  changed_at: "2026-12-09T00:00:00.000Z"
});
const brief: ManagementProposalInput = {
  source: "template",
  brief: "Разработка интернет-магазина",
  department_name: "Разработка",
  parent_id: null,
  template: "auto"
};

describe("Stars management proposals", () => {
  it("creates a deterministic bounded team without editing the saved structure", () => {
    const org = current();
    const proposal = proposeOrganizationManagement(org, brief);
    expect(proposal).toEqual(proposeOrganizationManagement(org, brief));
    expect(proposal.template).toBe("development");
    expect(proposal.configuration.participants).toHaveLength(4);
    expect(proposal.configuration.assignments[0]?.role).toBe("chief");
    expect(
      proposal.configuration.assignments
        .slice(1)
        .every((a) => a.manager_assignment_id === proposal.configuration.assignments[0]?.id)
    ).toBe(true);
    expect(proposal.configuration.assignments.every((a) => a.autonomy === "A2")).toBe(true);
    expect(proposal.execution_enabled).toBe(false);
    expect(proposal.requires_owner_confirmation).toBe(true);
    expect(org.configuration.departments).toEqual([]);
    expect(proposeOrganizationManagement({ ...org, version: 2 }, brief).proposal_id).not.toBe(
      proposal.proposal_id
    );
    expect(
      proposeOrganizationManagement({ ...org, team_scope: "org-draft-v1:other" }, brief).proposal_id
    ).not.toBe(proposal.proposal_id);
  });

  it("adds a subordinate unit without changing the existing agent identities", () => {
    const initial = current();
    const first = proposeOrganizationManagement(initial, brief);
    const org = { ...initial, version: 2, configuration: first.configuration };
    const next = proposeOrganizationManagement(org, {
      source: "template",
      brief: "Анализ расходов",
      department_name: "Финансы",
      parent_id: org.configuration.departments[0]!.id,
      template: "operations"
    });
    expect(next.configuration.participants.slice(0, 4)).toEqual(org.configuration.participants);
    expect(next.configuration.assignments[4]?.manager_assignment_id).toBe(
      org.configuration.assignments[0]?.id
    );
    expect(next.configuration.assignments.filter((a) => a.role === "chief")).toHaveLength(1);
    expect(next.changes.every((c) => c.operation === "add")).toBe(true);
  });

  it("rejects increased autonomy, reactivation and new human principals", () => {
    const initial = current();
    const org = {
      ...initial,
      configuration: proposeOrganizationManagement(initial, brief).configuration
    };
    const next = structuredClone(org.configuration);
    next.assignments[1]!.autonomy = "A6";
    expect(() =>
      proposeOrganizationManagement(org, { source: "candidate", configuration: next })
    ).toThrow("INVALID_ORGANIZATION");
    next.assignments[1]!.autonomy = "A2";
    org.configuration.assignments[1]!.status = "paused";
    expect(() =>
      proposeOrganizationManagement(org, { source: "candidate", configuration: next })
    ).toThrow("INVALID_ORGANIZATION");
    next.assignments[1]!.status = "paused";
    next.participants.push({ id: "human", kind: "human", name: "Human", autonomy: "A0" });
    expect(() =>
      proposeOrganizationManagement(org, { source: "candidate", configuration: next })
    ).toThrow("INVALID_ORGANIZATION");
  });

  it("accepts a safe role/profile adjustment but refuses removal or scope reassignment", () => {
    const initial = current();
    const org = {
      ...initial,
      configuration: proposeOrganizationManagement(initial, brief).configuration
    };
    const next = structuredClone(org.configuration);
    next.assignments[1]!.title = "Lead architect";
    next.assignments[1]!.status = "paused";
    const proposal = proposeOrganizationManagement(org, {
      source: "candidate",
      configuration: next
    });
    expect(proposal.changes).toEqual([
      {
        kind: "assignment",
        operation: "update",
        id: next.assignments[1]!.id,
        name: "Lead architect",
        fields: ["status", "title"]
      }
    ]);
    next.assignments.splice(1, 1);
    expect(() =>
      proposeOrganizationManagement(org, { source: "candidate", configuration: next })
    ).toThrow("INVALID_ORGANIZATION");
  });
});
