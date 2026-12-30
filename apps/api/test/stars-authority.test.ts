import type { AgentGrant } from "@cosmora/contracts";
import type { StoredStarsOrg } from "@cosmora/db";
import { describe, it, expect } from "vitest";
import { starsGrantAllows } from "../src/integrations/custom-connector-stars-guard.js";
import { starsReportingChain } from "@cosmora/core";
import { starsAuthorityChain } from "../src/stars-authority.js";

const at = Date.parse("2026-01-02T00:00:00Z");
const member = (
  id: string,
  role: string,
  parent: string | null,
  projects: string[] = []
): StoredStarsOrg["nodes"][number] => ({
  id,
  role,
  manager_id: parent,
  project_ids: projects,
  responsibility_zones: ["*"],
  status: "active",
  effective_from: "2026-01-01T00:00:00Z"
});
const org = (): StoredStarsOrg => ({
  version: 1,
  team_scope: "team",
  checksum: "test",
  nodes: [
    member("lead", "chief", null),
    member("sub", "submanager", "lead", ["p"]),
    member("worker", "executor", "sub")
  ]
});
describe("Stars authority", () => {
  it("pins the active accountable manager, project and effective dates", () => {
    const team = org();
    expect(starsAuthorityChain(team, "p", "worker", at)?.map((item) => item.id)).toEqual([
      "worker",
      "sub",
      "lead"
    ]);
    expect(starsAuthorityChain(team, "other", "worker", at)).toBeNull();
    team.nodes[0]!.project_ids = ["other"];
    expect(starsAuthorityChain(team, "p", "worker", at)).toBeNull();
    team.nodes[0]!.project_ids = [];
    team.nodes[0]!.effective_from = "2027-01-01T00:00:00Z";
    expect(starsAuthorityChain(team, "p", "worker", at)).toBeNull();
  });
  it("denies missing, paused, duplicate and cyclic reporting chains", () => {
    const team = org();
    for (const manager_id of ["missing", "sub", "worker"]) {
      team.nodes[0]!.manager_id = manager_id;
      expect(starsReportingChain(team, "worker", at)).toBeNull();
    }
    team.nodes[0]!.manager_id = null;
    team.nodes[1]!.status = "paused";
    expect(starsReportingChain(team, "worker", at)).toBeNull();
    team.nodes[1]!.status = "active";
    team.nodes.push({ ...team.nodes[1]! });
    expect(starsReportingChain(team, "worker", at)).toBeNull();
  });
  it("requires the exact operation, a nonzero grant and separate write authority", () => {
    const read = { connector: "orders", operation: "read", method: "GET" };
    const write = { connector: "orders", operation: "create", method: "POST" };
    const grant: AgentGrant = {
      project_id: "p",
      capability_ids: ["integration.private.use"],
      tool_ids: ["integration.orders.read", "integration.orders.create"],
      object_ids: [],
      data_scope_ids: [],
      budget: { currency: "USD", money_minor: 0, tokens: 0, operations: 1 },
      delegation_depth: 0,
      valid_until: "2030-01-01T00:00:00Z"
    };
    expect(starsGrantAllows(grant, read)).toBe(true);
    expect(starsGrantAllows(grant, write)).toBe(false);
    grant.capability_ids.push("external.communicate");
    expect(starsGrantAllows(grant, write)).toBe(true);
    expect(starsGrantAllows({ ...grant, tool_ids: [] }, write)).toBe(false);
    expect(starsGrantAllows(grant, { ...read, connector: "private" })).toBe(false);
    expect(starsGrantAllows({ ...grant, budget: { ...grant.budget, operations: 0 } }, read)).toBe(
      false
    );
    expect(starsGrantAllows({ ...grant, data_scope_ids: ["restricted"] }, read)).toBe(false);
    expect(starsGrantAllows({ ...grant, object_ids: ["private"] }, read)).toBe(false);
  });
});
