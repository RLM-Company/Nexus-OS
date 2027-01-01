import { expect, it } from "vitest";
import { isStarsOrganizationInput, type StarsOrganizationInput } from "@cosmora/contracts";
import { teamPlanets, quickAgent, copyAgent, retireAgent, reportingEdges } from "./team-graph";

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

it("copies an agent profile and active positions without its budget limits", () => {
  const base = quickAgent(empty, fields);
  const configured: StarsOrganizationInput = {
    ...base,
    departments: [
      ...base.departments,
      { id: "dept-two", name: "Второе подразделение", parent_id: null, autonomy: "A3" }
    ],
    participants: base.participants.map((person) =>
      person.id === "one"
        ? {
            ...person,
            status: "paused",
            autonomy: "A4",
            resource_limits: { max_model_requests: 12 },
            agent_profile: {
              function: "Исследователь",
              behavior: "Сомневается и проверяет",
              instructions: "Сверяй первичные источники",
              lifetime: "temporary",
              communication: {
                tone: "analytic",
                verbosity: "detailed",
                address: "formal",
                emoji: "none"
              }
            }
          }
        : person
    ),
    assignments: [
      ...base.assignments,
      {
        id: "job-two",
        participant_id: "one",
        department_id: "dept-two",
        manager_assignment_id: null,
        role: "manager",
        title: "Руководитель исследований",
        autonomy: "A3",
        status: "active",
        instructions: "Только второй бизнес"
      }
    ]
  };
  const ids = ["copy-person", "copy-job-one", "copy-job-two"];
  const copied = copyAgent(configured, "one", () => ids.shift()!);
  expect(copied.participants).toHaveLength(2);
  expect(copied.participants[1]).toMatchObject({
    id: "copy-person",
    name: "Лира (копия)",
    kind: "agent",
    autonomy: "A4",
    status: "paused",
    agent_profile: {
      function: "Исследователь",
      behavior: "Сомневается и проверяет",
      instructions: "Сверяй первичные источники",
      lifetime: "temporary",
      communication: {
        tone: "analytic",
        verbosity: "detailed",
        address: "formal",
        emoji: "none"
      }
    }
  });
  expect(copied.participants[1]).not.toHaveProperty("resource_limits");
  expect(copied.assignments).toEqual([
    ...configured.assignments,
    {
      ...configured.assignments[0]!,
      id: "copy-job-one",
      participant_id: "copy-person",
      role: "executor"
    },
    {
      ...configured.assignments[1]!,
      id: "copy-job-two",
      participant_id: "copy-person"
    }
  ]);
  expect(configured.participants[0]!.id).toBe("one");
});

it("creates unique copies and rejects human or retired agents", () => {
  const first = quickAgent(empty, fields);
  const firstIds = ["copy-one", "copy-one-job"];
  const copied = copyAgent(first, "one", () => firstIds.shift()!);
  const secondIds = ["copy-two", "copy-two-job"];
  const twice = copyAgent(copied, "one", () => secondIds.shift()!);
  expect(twice.participants[2]!.name).toBe("Лира (копия 2)");
  const human = structuredClone(first);
  human.participants[0]!.kind = "human";
  delete human.participants[0]!.agent_profile;
  expect(() => copyAgent(human, "one", () => "unused")).toThrow("ИИ-агента");
  const retired = structuredClone(first);
  retired.participants[0]!.status = "retired";
  expect(() => copyAgent(retired, "one", () => "unused")).toThrow("ИИ-агента");
});

it("hides archived agents from the map and rejects copying them", () => {
  const archived = quickAgent(empty, fields);
  archived.participants[0]!.archived = true;
  expect(isStarsOrganizationInput(archived)).toBe(true);
  expect(teamPlanets(archived, canvas)).toHaveLength(0);
  expect(reportingEdges(archived)).toHaveLength(0);
  expect(() => copyAgent(archived, "one", () => "unused")).toThrow("ИИ-агента");
});

it("keeps copied names within the contract limit and rejects reused identities", () => {
  const first = quickAgent(empty, { ...fields, name: "А".repeat(120) });
  const ids = ["copy-one", "copy-job"];
  const copied = copyAgent(first, "one", () => ids.shift()!);
  expect(copied.participants[1]!.name).toHaveLength(120);
  expect(isStarsOrganizationInput(copied)).toBe(true);
  expect(() => copyAgent(first, "one", () => "one")).toThrow("идентификатор");
});

it("keeps the owner-selected planet color and clones appearance independently", () => {
  const first = quickAgent(empty, fields);
  first.participants[0]!.appearance = { skin: "orbi", mood: "happy", planet_color: "ice" };
  const ids = ["copy-look", "copy-look-job"];
  const copied = copyAgent(first, "one", () => ids.shift()!);
  expect(copied.participants[1]!.appearance).toEqual(first.participants[0]!.appearance);
  expect(copied.participants[1]!.appearance).not.toBe(first.participants[0]!.appearance);
  expect(teamPlanets(copied, canvas).map((p) => p.color)).toEqual(["ice", "ice"]);
});

it("keeps a successor under the same chief and rejects indirect or paused successors", () => {
  let team = quickAgent(empty, fields);
  for (const [id, manager] of [
    ["two", "one"],
    ["three", "two"],
    ["four", "three"],
    ["five", "two"]
  ] as const) {
    team = quickAgent(team, {
      ...fields,
      id,
      assignmentId: "job-" + id,
      name: id,
      manager: "job-" + manager,
      satellite: true
    });
  }
  expect(() => retireAgent(team, "two", "four")).toThrow("косвенному");
  const promoted = retireAgent(team, "two", "three");
  expect(promoted.assignments[2]).toMatchObject({
    role: "manager",
    manager_assignment_id: "job-one"
  });
  expect(promoted.assignments[4]?.manager_assignment_id).toBe("job-three");
  expect(retireAgent(team, "two", "one").assignments[0]?.role).toBe("chief");
  expect(retireAgent(team, "five", "four").assignments[3]).toEqual(team.assignments[3]);
  team.participants[2]!.status = "paused";
  expect(() => retireAgent(team, "two", "three")).toThrow("действующую замену");
});
