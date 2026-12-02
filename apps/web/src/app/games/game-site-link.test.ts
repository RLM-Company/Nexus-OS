import { describe, expect, it } from "vitest";
import type { ManagerWork } from "@cosmora/contracts";
import { sellingSiteGoal } from "./game-site-link";

const base = {
  id: "work-1",
  project_id: "project-1",
  owner_id: "owner",
  actor_id: "owner",
  status: "completed",
  stage: "done",
  version: 1,
  pause_requested: false,
  approved: true,
  inflight_run_id: null,
  model_requests: 3,
  reserved_input_tokens: 0,
  reserved_output_tokens: 0,
  plan: null,
  draft: null,
  review: null,
  confirmation_id: null,
  error_code: null,
  events: [],
  created_at: "2026-11-28T00:00:00Z",
  updated_at: "2026-11-28T00:00:00Z",
  request: {
    client_request_id: "c1",
    goal: "Платформер про лунного робота: гравитация, прыжки, перезапуск.",
    worker_role: "analyst" as const
  }
} as unknown as ManagerWork;

describe("selling site goal composition", () => {
  it("uses the game title and the original brief without executable content", () => {
    const goal = sellingSiteGoal({
      ...base,
      plan: {
        summary: "Лунный робот",
        instructions: "i",
        complexity: "simple",
        needs_critic: false,
        requires_external_actions: false
      }
    });
    expect(goal).toContain("«Лунный робот»");
    expect(goal).toContain("Платформер про лунного робота");
    expect(goal).toContain("Kosmora Games");
    expect(goal).not.toMatch(/<script|javascript:/i);
  });

  it("falls back to the request goal when no plan exists", () => {
    const goal = sellingSiteGoal(base);
    expect(goal).toContain("Продающий сайт к игре");
    expect(goal).toContain("Платформер про лунного робота");
  });

  it("stays inside the server goal limit", () => {
    const long: ManagerWork = {
      ...base,
      request: { ...base.request, goal: "д".repeat(8000) }
    };
    expect(sellingSiteGoal(long).length).toBeLessThanOrEqual(8000);
  });
});
