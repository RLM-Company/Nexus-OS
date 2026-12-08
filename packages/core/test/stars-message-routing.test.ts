import { describe, expect, it } from "vitest";
import {
  authorizeStarsDialogue,
  StarsRoutingError,
  starsDialogueKey
} from "../src/stars-message-routing.js";
import { createStarsOrg, type StarsOrgNode } from "../src/stars-hierarchy.js";

const node = (
  id: string,
  role: StarsOrgNode["role"],
  manager_id: string | null,
  project_ids: string[]
): StarsOrgNode => ({
  id,
  role,
  manager_id,
  responsibility_zones: [],
  project_ids,
  status: "active",
  effective_from: "2026-12-08T00:00:00Z"
});

const org = createStarsOrg("team-a", [
  node("owner", "owner", null, ["p1", "p2"]),
  node("chief", "chief", "owner", ["p1"]),
  node("executor", "executor", "chief", ["p1"]),
  node("peer", "executor", "chief", ["p1"]),
  node("other-project", "executor", "owner", ["p2"])
]);

const request = (from: string, to: string, project_id = "p1") => ({
  from,
  to,
  text: "подготовить отчёт",
  project_id
});

describe("Stars dialogue routing", () => {
  it("delivers manager→executor and executor→manager replies", () => {
    expect(authorizeStarsDialogue(org, request("chief", "executor"))).toBeDefined();
    expect(authorizeStarsDialogue(org, request("executor", "chief"))).toBeDefined();
  });

  it("delivers peer executors with a common manager in the same project", () => {
    expect(authorizeStarsDialogue(org, request("executor", "peer"))).toBeDefined();
  });

  it("refuses cross-project and unrelated delivery", () => {
    expect(() => authorizeStarsDialogue(org, request("executor", "other-project"))).toThrow(
      StarsRoutingError
    );
    expect(() => authorizeStarsDialogue(org, request("executor", "other-project"))).toThrow(
      "CROSS_PROJECT"
    );
  });

  it("refuses unknown or paused participants", () => {
    expect(() => authorizeStarsDialogue(org, request("ghost", "executor"))).toThrow(
      "UNKNOWN_SENDER"
    );
    const paused = {
      ...org,
      nodes: org.nodes.map((n) => (n.id === "executor" ? { ...n, status: "paused" as const } : n))
    };
    expect(() => authorizeStarsDialogue(paused, request("chief", "executor"))).toThrow(
      "UNKNOWN_SENDER"
    );
  });

  it("uses a stable key so a reconnect replay cannot duplicate a task", () => {
    const first = starsDialogueKey(request("chief", "executor"));
    const replay = starsDialogueKey(request("chief", "executor"));
    expect(replay).toBe(first);
    expect(starsDialogueKey(request("chief", "executor", "p2"))).not.toBe(first);
  });
});
