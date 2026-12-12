import { expect, it } from "vitest";
import { isStarsOrganizationInput, type StarsOrganizationInput } from "@cosmora/contracts";
import { teamPlanets, quickAgent, retireAgent, reportingEdges } from "./team-graph";

const empty: StarsOrganizationInput = {
  name: "Team",
  autonomy: "A3",
  departments: [],
  participants: [],
  assignments: []
};
const fields = {
  id: "one",
  assignmentId: "job-one",
  departmentId: "dept",
  name: "Лира",
  role: "Аналитик",
  manager: "",
  autonomy: "A2" as const,
  instructions: "Проверяй источники",
  satellite: false
};
const canvas = { nodes: [], edges: [], viewport: { zoom: 1, x: 0, y: 0 } };
it("creates an executable structural position in one action, retains ceilings and represents one agent once", () => {
  const created = quickAgent(empty, fields);
  expect(isStarsOrganizationInput(created)).toBe(true);
  expect(created.assignments[0]).toMatchObject({
    participant_id: "one",
    role: "chief",
    autonomy: "A2"
  });
  expect(created.autonomy).toBe("A3");
  const multiple = {
    ...created,
    assignments: [
      ...created.assignments,
      { ...created.assignments[0]!, id: "second-job", role: "executor" as const }
    ]
  };
  expect(teamPlanets(multiple, canvas)).toHaveLength(1);
  expect(teamPlanets(multiple, canvas)[0]!.assignments).toHaveLength(2);
  expect(() => quickAgent(created, { ...fields, id: "another" })).toThrow("именем");
});
it("places subagents as satellites, preserves manual coordinates and never turns drawing into authority", () => {
  const parent = quickAgent(empty, fields);
  const team = quickAgent(parent, {
    ...fields,
    id: "two",
    assignmentId: "job-two",
    name: "Кай",
    manager: "job-one",
    satellite: true
  });
  const nodes = teamPlanets(team, canvas);
  expect(nodes[1]!.satellite_of).toBe("one");
  expect(nodes[1]!.x).not.toBe(nodes[0]!.x);
  const saved = {
    ...canvas,
    nodes: [{ participant_id: "two", x: 35, y: 91, color: "slate" as const, satellite_of: "one" }]
  };
  expect(teamPlanets(team, saved)[1]).toMatchObject({ x: 35, y: 91, color: "slate" });
  expect(reportingEdges(team)).toHaveLength(1);
  expect(team.participants[1]!.autonomy).toBe("A2");
});
it("retirement preserves principals and requires a replacement for live subordinates", () => {
  const parent = quickAgent(empty, fields);
  const team = quickAgent(parent, {
    ...fields,
    id: "two",
    assignmentId: "job-two",
    name: "Кай",
    manager: "job-one",
    satellite: true
  });
  expect(() => retireAgent(team, "one", "")).toThrow("замену");
  const next = retireAgent(team, "one", "two");
  expect(next.participants).toHaveLength(2);
  expect(next.assignments).toHaveLength(2);
  expect(next.participants[0]!.status).toBe("retired");
  expect(next.assignments[0]!.participant_id).toBe("one");
  expect(next.assignments[1]).toMatchObject({
    participant_id: "two",
    role: "chief",
    manager_assignment_id: null
  });
  expect(teamPlanets(next, canvas)).toHaveLength(1);
  expect(teamPlanets(next, canvas)[0]!.satellite_of).toBeNull();
});
