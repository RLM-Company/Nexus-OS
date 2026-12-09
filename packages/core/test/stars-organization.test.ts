import type { StarsOrganizationInput } from "@cosmora/contracts";
import { describe, expect, it } from "vitest";
import { organizationAssignments } from "../src/stars-organization.js";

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
