import { it, expect } from "vitest";
import { rankExecutors, ownerTrackRecord } from "@cosmora/core";
import { completeMeetingBasis, type OrganizationTaskPlan } from "@cosmora/contracts";
const ids = ["alpha", "beta", "human", "paused", "limited", "chief"];
const team = {
  team_scope: "team",
  version: 2,
  configuration: {
    participants: ids.map((id) => ({
      id,
      kind: id === "human" ? "human" : "agent",
      status: id === "paused" ? "paused" : "active"
    })),
    assignments: ids.map((id) => ({
      id,
      participant_id: id,
      title: id === "beta" ? "Редактор" : "Аналитик",
      role: id === "chief" ? "chief" : "executor"
    }))
  },
  assignments: ids.map((id) => ({
    assignment_id: id,
    available_for_future_execution: true,
    effective_autonomy_ceiling: id === "limited" ? "A1" : "A2"
  }))
} as unknown as Parameters<typeof rankExecutors>[0];
it("uses available positions only and cannot expand the manager's allowed set", () => {
  expect(rankExecutors(team, "Редактура", []).map((r) => r.assignment_id)).toEqual([
    "beta",
    "alpha"
  ]);
  expect(
    rankExecutors(team, "Редактура", [], [], new Set(["alpha", "paused", "limited"])).map(
      (r) => r.assignment_id
    )
  ).toEqual(["alpha"]);
  expect(rankExecutors(team, "Редактура", [], [], new Set())).toEqual([]);
});
it("counts each owner approval once and ignores cancellations and stale teams", () => {
  const plan = {
    team_scope: "team",
    organization_version: 2,
    id: "one",
    input: {
      nodes: ["a", "b", "c"].map((id) => ({
        id,
        title: "Сверка",
        goal: "баланс",
        assignment_id: "beta"
      }))
    },
    reports: [
      { node_id: "a", organization_version: 2, action: "accept_report" },
      { node_id: "b", organization_version: 2, action: "cancel" }
    ]
  } as unknown as OrganizationTaskPlan;
  const records = ownerTrackRecord(team, [
    plan,
    plan,
    { ...plan, id: "two", team_scope: "other" },
    { ...plan, id: "three", organization_version: 1 }
  ]);
  expect(records).toHaveLength(2);
  expect(rankExecutors(team, "Сверка", records)[0]).toMatchObject({
    assignment_id: "beta",
    similar: 1,
    accepted: 1,
    load: 1
  });
  expect(rankExecutors(team, "Макет", records)[0]?.assignment_id).toBe("alpha");
  expect(
    rankExecutors(team, "Макет", [], [{ assignment_id: "alpha", title: "", goal: "" }])[0]
      ?.assignment_id
  ).toBe("beta");
});
it("keeps all sides of disputed claims together", () => {
  const p = {
    claims: [{ id: "a" }, { id: "b" }],
    objections: [
      { id: "x", target_claim_id: "a" },
      { id: "y", target_claim_id: "a" }
    ]
  } as Parameters<typeof completeMeetingBasis>[0];
  for (const basis of [["a"], ["a", "x"], ["x", "b"], ["a", "x", "y", "y"], []])
    expect(completeMeetingBasis(p, basis)).toBe(false);
  expect(completeMeetingBasis(p, ["a", "x", "y"])).toBe(true);
  expect(completeMeetingBasis(p, ["b"])).toBe(true);
});
