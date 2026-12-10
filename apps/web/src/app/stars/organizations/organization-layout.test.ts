import { describe, expect, it } from "vitest";
import type { StarsOrganizationInput } from "@cosmora/contracts";
import { departmentRows, eligibleManagers, type Department } from "./organization-layout";

const dept = (id: string, parent_id: string | null): Department => ({
  id,
  name: id,
  parent_id,
  autonomy: "A2"
});
describe("organization canvas layout", () => {
  it("orders parents before children and never loops on malformed unsaved structures", () => {
    expect(
      departmentRows([dept("child", "root"), dept("root", null), dept("deep", "child")]).map(
        ({ department, depth }) => [department.id, depth]
      )
    ).toEqual([
      ["root", 0],
      ["child", 1],
      ["deep", 2]
    ]);
    expect(
      departmentRows([dept("a", "b"), dept("b", "a"), dept("orphan", "unknown")])
    ).toHaveLength(3);
  });
  it("offers only eligible ancestor managers and excludes the same participant", () => {
    const input: StarsOrganizationInput = {
      name: "Group",
      autonomy: "A2",
      departments: [dept("root", null), dept("a", "root"), dept("b", "root")],
      participants: [],
      assignments: [
        {
          id: "lead",
          participant_id: "p1",
          department_id: "root",
          manager_assignment_id: null,
          role: "chief",
          title: "Chief",
          autonomy: "A2"
        },
        {
          id: "self",
          participant_id: "p2",
          department_id: "root",
          manager_assignment_id: null,
          role: "manager",
          title: "Same agent",
          autonomy: "A2"
        },
        {
          id: "other",
          participant_id: "p3",
          department_id: "b",
          manager_assignment_id: null,
          role: "manager",
          title: "Sibling",
          autonomy: "A2"
        },
        {
          id: "worker",
          participant_id: "p2",
          department_id: "a",
          manager_assignment_id: null,
          role: "executor",
          title: "Worker",
          autonomy: "A2"
        }
      ]
    };
    expect(eligibleManagers(input, input.assignments[3]!).map((a) => a.id)).toEqual(["lead"]);
  });
});
