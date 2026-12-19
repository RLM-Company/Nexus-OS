import type { StarsOrganizationInput } from "@cosmora/contracts";
import { describe, expect, it } from "vitest";
import {
  organizationAssignments,
  validateOrganizationRevision
} from "../src/stars-organization.js";

const scope = "org-draft-v1:fixture";
const fixture = (): StarsOrganizationInput => ({
  name: "Holding",
  autonomy: "A5",
  departments: [
    { id: "hq", name: "HQ", parent_id: null, autonomy: "A5" },
    { id: "a", name: "Business A", parent_id: "hq", autonomy: "A4" },
    { id: "b", name: "Business B", parent_id: "hq", autonomy: "A2" }
  ],
  participants: [
    { id: "ceo", name: "CEO", kind: "agent", autonomy: "A4" },
    { id: "finance", name: "CFO", kind: "agent", autonomy: "A6" },
    { id: "human", name: "Human position", kind: "human", autonomy: "A2" }
  ],
  assignments: [
    {
      id: "chief",
      department_id: "hq",
      participant_id: "ceo",
      manager_assignment_id: null,
      role: "chief",
      title: "Chief",
      autonomy: "A6"
    },
    {
      id: "finance-a",
      department_id: "a",
      participant_id: "finance",
      manager_assignment_id: "chief",
      role: "manager",
      title: "Finance A",
      autonomy: "A6"
    },
    {
      id: "finance-b",
      department_id: "b",
      participant_id: "finance",
      manager_assignment_id: "chief",
      role: "executor",
      title: "Finance B",
      autonomy: "A6"
    }
  ]
});

describe("organization draft assignments", () => {
  it("isolates separate assignments and applies all inherited ceilings", () => {
    const input = fixture();
    const [chief, a, b] = organizationAssignments(scope, input);
    expect(chief?.effective_autonomy_ceiling).toBe("A4");
    expect(a?.effective_autonomy_ceiling).toBe("A4");
    expect(b?.effective_autonomy_ceiling).toBe("A2");
    expect(a?.scope_key).not.toBe(b?.scope_key);
    expect(a?.scope_key).not.toBe(
      organizationAssignments("org-draft-v1:other", input)[1]?.scope_key
    );
  });

  it("rejects foreign department, sibling manager and duplicate assignment", () => {
    const input = fixture();
    input.assignments[2]!.manager_assignment_id = "finance-a";
    expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
    input.assignments[2]!.manager_assignment_id = "chief";
    input.assignments[2]!.department_id = "foreign";
    expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
    input.assignments[2]!.department_id = "a";
    expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
  });

  it("rejects cycles and executor managers", () => {
    const input = fixture();
    input.departments[0]!.parent_id = "a";
    expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
    input.departments[0]!.parent_id = null;
    input.assignments[0]!.role = "executor";
    expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
    input.assignments[0]!.role = "manager";
    input.assignments[1]!.department_id = "hq";
    input.assignments[0]!.manager_assignment_id = "finance-a";
    expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
  });
});

describe("agent lifecycle and profile revisions", () => {
  it("pauses all assignments of a participant and only descendants of a paused manager", () => {
    const input = fixture();
    input.participants[1]!.status = "paused";
    expect(
      organizationAssignments(scope, input).map((a) => a.available_for_future_execution)
    ).toEqual([true, false, false]);
    input.participants[1]!.status = "active";
    input.assignments[0]!.status = "paused";
    expect(organizationAssignments(scope, input).map((a) => a.effective_autonomy_ceiling)).toEqual([
      "A0",
      "A0",
      "A0"
    ]);
    input.assignments[0]!.status = "active";
    input.assignments[1]!.status = "paused";
    expect(
      organizationAssignments(scope, input).map((a) => a.available_for_future_execution)
    ).toEqual([true, false, true]);
  });

  it("archives and restores an agent without changing its principal or assignment identity", () => {
    const previous = fixture();
    const archived = structuredClone(previous);
    archived.participants[1]!.archived = true;
    expect(() => validateOrganizationRevision(previous, archived)).not.toThrow();
    expect(
      organizationAssignments(scope, archived).map(
        (assignment) => assignment.available_for_future_execution
      )
    ).toEqual([true, false, false]);

    const restored = structuredClone(archived);
    delete restored.participants[1]!.archived;
    expect(() => validateOrganizationRevision(archived, restored)).not.toThrow();
    expect(
      organizationAssignments(scope, restored).map(
        (assignment) => assignment.available_for_future_execution
      )
    ).toEqual([true, true, true]);
  });

  it("rejects archiving humans and managers with non-archived descendants", () => {
    const human = fixture();
    human.participants[2]!.archived = true;
    expect(() => organizationAssignments(scope, human)).toThrow("INVALID_ORGANIZATION");

    const manager = fixture();
    manager.participants[0]!.archived = true;
    expect(() => organizationAssignments(scope, manager)).toThrow("INVALID_ORGANIZATION");
  });

  it("keeps agent personality distinct from position instructions", () => {
    const input = fixture();
    input.participants[1]!.agent_profile = {
      function: "Finance",
      behavior: "Sceptical",
      instructions: "Check totals",
      lifetime: "permanent",
      communication: {
        tone: "analytic",
        verbosity: "detailed",
        address: "formal",
        emoji: "none"
      }
    };
    input.assignments[1]!.instructions = "Business A only";
    input.assignments[2]!.instructions = "Business B only";
    const baseline = organizationAssignments(scope, input);
    expect(baseline).toHaveLength(3);
    input.participants[1]!.agent_profile.communication!.tone = "creative";
    expect(organizationAssignments(scope, input)).toEqual(baseline);
    expect(input.participants[0]!.agent_profile).toBeUndefined();
    input.participants[2]!.agent_profile = input.participants[1]!.agent_profile;
    expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
  });

  it("prevents reusing a position identity for different data or reviving retired principals", () => {
    const previous = fixture();
    const next = structuredClone(previous);
    next.assignments[1]!.participant_id = "human";
    expect(() => validateOrganizationRevision(previous, next)).toThrow("INVALID_ORGANIZATION");
    next.assignments[1]!.participant_id = "finance";
    next.assignments[1]!.department_id = "b";
    expect(() => validateOrganizationRevision(previous, next)).toThrow("INVALID_ORGANIZATION");
    next.assignments[1]!.department_id = "a";
    next.assignments[1]!.status = "retired";
    expect(() => validateOrganizationRevision(previous, next)).not.toThrow();
    expect(() => validateOrganizationRevision(next, previous)).toThrow("INVALID_ORGANIZATION");
    next.assignments.splice(1, 1);
    expect(() => validateOrganizationRevision(previous, next)).toThrow("INVALID_ORGANIZATION");
  });
});

it("validates server-synced appearance without altering agent authority", () => {
  const input = fixture();
  const before = organizationAssignments(scope, input);
  input.participants[0]!.appearance = { skin: "orbi", mood: "happy", planet_color: "ice" };
  expect(organizationAssignments(scope, input)).toEqual(before);
  input.participants[0]!.appearance.skin = "https://example.invalid/tracker.png";
  expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
  input.participants[0]!.appearance.skin = "data:image/svg+xml;base64,AAAA";
  expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
  input.participants[0]!.appearance.skin = "data:image/webp;base64," + "A".repeat(24576);
  expect(() => organizationAssignments(scope, input)).toThrow("INVALID_ORGANIZATION");
});
