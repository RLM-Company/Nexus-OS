import Fastify from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { IdentityContext } from "@cosmora/contracts";
import { registerStarsEnvironmentRoutes } from "../src/stars-environment-routes.js";

const root = mkdtempSync(join(tmpdir(), "stars-env-routes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const identity: IdentityContext = {
  owner_id: "owner-a",
  actor_id: "owner-a",
  actor_kind: "owner",
  session_id: "s1",
  assurance: "local",
  authenticated_at: "2026-12-08T00:00:00Z",
  expires_at: "2026-12-09T00:00:00Z"
};

function appFor() {
  const app = Fastify();
  registerStarsEnvironmentRoutes({
    app,
    identityFor: () => identity,
    localRoot: join(root, "local"),
    handoffRoot: join(root, "handoff")
  });
  return app;
}

const handoff = {
  format: "kosmora.stars-environment-handoff.v1",
  task_id: "task-r1",
  from: "local",
  to: "remote",
  source_lease_id: "lease-pc",
  target_lease_id: "lease-cloud",
  input_versions: { brief: "v1" },
  ready_files: [],
  unfinished_operations: ["publish"],
  checkpoint: "cp-1",
  external_effects: [{ operation_id: "op-1", status: "verified_not_done" }],
  permission_check: "granted",
  created_at: "2026-12-08T12:00:00.000Z"
};

describe("Stars environment routes", () => {
  it("reports honest availability without claiming a cloud desktop", async () => {
    const app = appFor();
    const response = await app.inject({ method: "GET", url: "/api/v1/stars/environments" });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      environments: Array<{
        kind: string;
        available: boolean;
        supports: { desktop: boolean; browser: boolean };
      }>;
    }>();
    expect(body.environments.find((e) => e.kind === "remote")?.available).toBe(false);
    expect(
      body.environments.every((e) => e.supports.desktop === false && e.supports.browser === false)
    ).toBe(true);
    await app.close();
  });

  it("refuses a handoff with unknown external effect or denied permission", async () => {
    const app = appFor();
    const bad = await app.inject({
      method: "POST",
      url: "/api/v1/stars/environments/handoff",
      payload: {
        task_id: "task-r2",
        handoff: {
          ...handoff,
          task_id: "task-r2",
          external_effects: [{ operation_id: "op-1", status: "unknown" }]
        }
      }
    });
    expect(bad.statusCode).toBe(409);
    const denied = await app.inject({
      method: "POST",
      url: "/api/v1/stars/environments/handoff",
      payload: {
        task_id: "task-r3",
        handoff: { ...handoff, task_id: "task-r3", permission_check: "denied" }
      }
    });
    expect(denied.statusCode).toBe(400);
    await app.close();
  });

  it("prepares a handoff idempotently and exposes recovery state", async () => {
    const app = appFor();
    const payload = { task_id: "task-r1", handoff };
    const first = await app.inject({
      method: "POST",
      url: "/api/v1/stars/environments/handoff",
      payload
    });
    const replay = await app.inject({
      method: "POST",
      url: "/api/v1/stars/environments/handoff",
      payload
    });
    expect(first.statusCode).toBe(202);
    expect(replay.statusCode).toBe(202);
    const recovered = await app.inject({
      method: "GET",
      url: "/api/v1/stars/environments/handoff/task-r1"
    });
    expect(recovered.json<{ state: string }>().state).toBe("prepared");
    await app.close();
  });
});
