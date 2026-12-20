import type { StarsOrganization, WorkDag } from "@cosmora/contracts";
import { describe, expect, it } from "vitest";
import { createStarsOrg, resolveAssignee, type StarsOrgNode } from "../src/stars-hierarchy.js";
import { buildAgentContext, type AgentKnowledge } from "../src/stars-agent-context.js";
import { selectOrganizationParallelWave } from "../src/stars-organization-tasks.js";

const at = "2026-12-16T00:00:00.000Z";
const node = (
  id: string,
  role: StarsOrgNode["role"],
  manager_id: string | null,
  responsibility_zones: string[],
  project_ids: string[] = [],
  status: StarsOrgNode["status"] = "active"
): StarsOrgNode => ({
  id,
  role,
  manager_id,
  responsibility_zones,
  project_ids,
  status,
  effective_from: at
});

describe("Stars A03–A05 admission guards", () => {
  it("rejects a foreign executor project and inactive or out-of-scope superior", () => {
    const roster = [
      node("owner", "owner", null, ["*"]),
      node("chief", "chief", "owner", ["*"]),
      node("manager", "submanager", "chief", ["research"], ["p1"]),
      node("agent", "executor", "manager", ["research"])
    ];
    const org = createStarsOrg("team", roster);
    expect(resolveAssignee(org, "manager", "research", "p1")?.id).toBe("agent");
    expect(resolveAssignee(org, "manager", "research", "p2")).toBeNull();
    for (const change of [
      { ...roster[1]!, status: "paused" as const },
      { ...roster[1]!, responsibility_zones: ["delivery"] },
      { ...roster[3]!, project_ids: ["p2"] }
    ]) {
      const changed = createStarsOrg(
        "team",
        roster.map((n) => (n.id === change.id ? change : n))
      );
      expect(resolveAssignee(changed, "manager", "research", "p1")).toBeNull();
    }
  });

  it("excludes foreign business context and admits only the named handoff recipient", () => {
    const fact: AgentKnowledge = {
      id: "fact",
      scope: "team",
      kind: "fact",
      title: "Allowed fact",
      text: "Allowed",
      origin: { owner_id: "owner", business_id: "b1" },
      version: 1,
      updated_at: at
    };
    const handoff: AgentKnowledge = {
      ...fact,
      id: "handoff",
      kind: "handoff",
      handoff_to: "agent-b"
    };
    const knowledge: AgentKnowledge[] = [
      fact,
      handoff,
      { ...fact, id: "unnamed", kind: "handoff" },
      { ...fact, id: "foreign", origin: { owner_id: "owner", business_id: "b2" } }
    ];
    const request = {
      agent_id: "agent-a",
      owner_id: "owner",
      business_id: "b1",
      project_id: "p1",
      step: "review",
      query: "review",
      max_bytes: 16000,
      allowed_scopes: ["team"] as const,
      now: at
    };
    expect(buildAgentContext(knowledge, request).items.map((i) => i.id)).toEqual(["fact"]);
    expect(
      buildAgentContext(knowledge, { ...request, replacing_agent_id: "agent-b" }).items.map(
        (i) => i.id
      )
    ).toEqual(["fact"]);
    expect(
      buildAgentContext(knowledge, {
        ...request,
        agent_id: "agent-b",
        replacing_agent_id: "agent-b"
      })
        .items.map((i) => i.id)
        .sort()
    ).toEqual(["fact", "handoff"]);
  });
});

describe("Stars bounded parallel waves", () => {
  const org: StarsOrganization = {
    kind: "organization_draft_v1",
    team_scope: "org-draft-v1:team",
    version: 1,
    changed_by: "owner",
    changed_at: at,
    configuration: {
      name: "Team",
      autonomy: "A4",
      resource_limits: { max_concurrent_work: 3 },
      departments: [{ id: "d", name: "Research", parent_id: null, autonomy: "A4" }],
      participants: ["a", "b"].map((id) => ({
        id,
        name: id,
        kind: "agent",
        autonomy: "A4",
        resource_limits: { max_concurrent_work: 2 }
      })),
      assignments: ["a", "b"].map((id) => ({
        id,
        participant_id: id,
        department_id: "d",
        manager_assignment_id: null,
        role: "executor",
        title: id,
        autonomy: "A4"
      }))
    }
  };
  const graph: Pick<WorkDag, "organization_stage" | "nodes"> = {
    organization_stage: {
      team_scope: org.team_scope,
      organization_version: 1,
      plan_id: "plan",
      plan_version: 1,
      assignments: ["a1", "a2", "b1"].map((id) => ({
        node_id: id,
        assignment_id: id[0]!,
        participant_id: id[0]!,
        effective_autonomy_ceiling: "A4"
      }))
    },
    nodes: ["a1", "a2", "b1"].map((id) => ({
      id,
      title: id,
      goal: "Review",
      depends_on: [],
      attempts: [],
      artifacts: [],
      status: "pending",
      blocked_reason: null
    }))
  };
  const ready = ["a1", "a2", "b1"];

  it("shares available slots across agents without changing assignments", () => {
    expect(selectOrganizationParallelWave(org, graph, ready, 2, new Map())).toEqual(["a1", "b1"]);
    expect(selectOrganizationParallelWave(org, graph, ready, 3, new Map([["a", 2]]))).toEqual([
      "b1"
    ]);
    expect(
      selectOrganizationParallelWave(
        org,
        graph,
        ready,
        3,
        new Map([
          ["a", 2],
          ["b", 1]
        ])
      )
    ).toEqual([]);
  });

  it("waits for dependencies and rejects stale organization snapshots", () => {
    expect(selectOrganizationParallelWave(org, graph, ["a2"], 2, new Map())).toEqual(["a2"]);
    expect(selectOrganizationParallelWave(org, graph, ready, 2, new Map([["a", -1]]))).toEqual([]);
    expect(
      selectOrganizationParallelWave({ ...org, version: 2 }, graph, ready, 2, new Map())
    ).toEqual([]);
  });
});
