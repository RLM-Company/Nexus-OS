import { describe, expect, it } from "vitest";
import {
  applyStarsMissionEvent,
  createStarsMission,
  createStarsOrg,
  type StarsOrgNode
} from "../src/index.js";

const at = "2026-12-19T12:00:00.000Z";
const node = (
  id: string,
  role: StarsOrgNode["role"],
  manager_id: string | null,
  zones: string[],
  projects: string[]
): StarsOrgNode => ({
  id,
  role,
  manager_id,
  responsibility_zones: zones,
  project_ids: projects,
  status: "active",
  effective_from: at
});

/** A11 — synthetic acceptance team from the assignment:
 * manager, researcher, analyst, presentation maker, critic.
 * No model, no provider, no paid request: only the real state machine. */
describe("A11 — main Stars acceptance scenario (synthetic team)", () => {
  it("distributes dependent work, survives failure, verifies and delivers one result", () => {
    const org = createStarsOrg("launch-team", [
      node("owner", "owner", null, ["*"], ["launch-team"]),
      node("manager", "chief", "owner", ["*"], ["launch-team"]),
      node("researcher", "executor", "manager", ["research"], ["launch-team"]),
      node("analyst", "executor", "manager", ["analysis"], ["launch-team"]),
      node("presenter", "executor", "manager", ["presentation"], ["launch-team"]),
      node("critic", "senior", "manager", ["review"], ["launch-team"])
    ]);
    expect(org.nodes.find((n) => n.id === "manager")?.manager_id).toBe("owner");

    let state = createStarsMission({ id: "launch-mission", team_scope: "launch-team" });
    state = applyStarsMissionEvent(state, {
      type: "brief",
      goal: "Исследовать материалы запуска, определить аудиторию, план продвижения, презентацию и проверить выводы",
      author: "owner",
      responsible: "manager",
      input_versions: ["materials@7", "org@1"],
      criteria: ["достоверность", "презентация"],
      acceptance_rules: ["итог принимает владелец"]
    });
    state = applyStarsMissionEvent(state, {
      type: "plan",
      agents: [
        { id: "manager", role: "manager", task: "координировать", context_scopes: ["launch-team"] },
        {
          id: "researcher",
          role: "executor",
          task: "исследовать аудиторию",
          context_scopes: ["launch-team"]
        },
        {
          id: "analyst",
          role: "executor",
          task: "план продвижения",
          context_scopes: ["launch-team"]
        },
        { id: "presenter", role: "executor", task: "презентация", context_scopes: ["launch-team"] },
        { id: "critic", role: "senior", task: "проверить выводы", context_scopes: ["launch-team"] }
      ],
      dependencies: {
        analyst: ["researcher"],
        presenter: ["analyst"]
      }
    });
    expect(state.stage).toBe("working");
    expect(state.agents).toHaveLength(5);

    // Dependencies are enforced by the state machine (checked below).

    // A failed researcher is replaced; dependent work stays blocked until handoff.
    state = applyStarsMissionEvent(state, {
      type: "fail",
      agent_id: "researcher",
      reason: "RESEARCHER_UNAVAILABLE"
    });
    state = applyStarsMissionEvent(state, {
      type: "replace",
      failed_agent_id: "researcher",
      replacement_id: "researcher-b"
    });
    expect(state.dependencies.analyst).toEqual(["researcher-b"]);
    expect(
      applyStarsMissionEvent(state, {
        type: "result",
        agent_id: "analyst",
        summary: "ранний результат"
      }).results.some((r) => r.agent_id === "analyst")
    ).toBe(false);

    // Independent work of the critic is not blocked by the failed branch.
    expect(
      applyStarsMissionEvent(state, {
        type: "result",
        agent_id: "critic",
        summary: "предварительная проверка"
      }).results.some((r) => r.agent_id === "critic")
    ).toBe(true);

    // Sequential delivery with handoff of the presentation artifact.
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "researcher-b",
      summary: "аудитория: 25-40 лет"
    });
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "analyst",
      summary: "план: 3 канала"
    });
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "presenter",
      summary: "презентация из 8 слайдов",
      artifact_ref: "artifact-launch-8"
    });
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "critic",
      summary: "проверено: выводы совпадают с источниками"
    });
    expect(state.results).toHaveLength(4);
    expect(state.results.find((r) => r.agent_id === "presenter")?.artifact_ref).toBe(
      "artifact-launch-8"
    );

    // Reject one weak result and retry only that step.
    state = applyStarsMissionEvent(state, {
      type: "verify",
      agent_id: "presenter",
      verdict: "rejected",
      verified_by: "critic"
    });
    expect(state.results.find((r) => r.agent_id === "presenter")?.verification).toBe("rejected");
    state = applyStarsMissionEvent(state, {
      type: "result",
      agent_id: "presenter",
      summary: "презентация из 8 слайдов с источниками",
      artifact_ref: "artifact-launch-8-v2"
    });
    for (const id of ["researcher-b", "analyst", "presenter", "critic"]) {
      state = applyStarsMissionEvent(state, {
        type: "verify",
        agent_id: id,
        verdict: "verified",
        verified_by: "critic"
      });
    }
    state = applyStarsMissionEvent(state, {
      type: "combine",
      summary: "Итог: аудитория, план, презентация, проверка критиком"
    });
    expect(state.stage).toBe("completed");
    const accepted = applyStarsMissionEvent(state, { type: "accept", actor: "owner" });
    expect(accepted.accepted_by_human).toBe("owner");
    expect(accepted.history.some((entry) => entry.includes("accept"))).toBe(true);
  });
});
