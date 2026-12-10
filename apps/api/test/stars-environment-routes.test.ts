import Fastify from "fastify";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { IdentityContext } from "@cosmora/contracts";
import type { StarsEnvironmentHandoff } from "@cosmora/core";
import { createHandoffStore } from "../src/stars-environment-handoff-store.js";
import {
  ownerEnvironmentRoot,
  registerStarsEnvironmentRoutes
} from "../src/stars-environment-routes.js";

const root = mkdtempSync(join(tmpdir(), "stars-env-routes-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let identity: IdentityContext = {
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

const handoff: StarsEnvironmentHandoff = {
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
    expect(bad.statusCode).toBe(503);
    const denied = await app.inject({
      method: "POST",
      url: "/api/v1/stars/environments/handoff",
      payload: {
        task_id: "task-r3",
        handoff: { ...handoff, task_id: "task-r3", permission_check: "denied" }
      }
    });
    expect(denied.statusCode).toBe(503);
    await app.close();
  });

  it("rejects client-asserted permission and isolates trusted recovery metadata", async () => {
    const app = appFor();
    const original = identity;
    try {
      const first = await app.inject({
        method: "POST",
        url: "/api/v1/stars/environments/handoff",
        payload: { task_id: handoff.task_id, handoff }
      });
      expect(first.statusCode).toBe(503);
      const url = "/api/v1/stars/environments/handoff/" + handoff.task_id;
      expect((await app.inject(url)).json<{ state: string }>().state).toBe("missing");
      const store = createHandoffStore(
        ownerEnvironmentRoot(join(root, "handoff"), identity.owner_id)
      );
      store.prepare(handoff, handoff.created_at);
      const recovered = (await app.inject(url)).json<{ state: string; handoff?: unknown }>();
      expect(recovered.state).toBe("prepared");
      expect(recovered.handoff).toBeUndefined();
      identity = { ...original, owner_id: "owner-b", actor_id: "owner-b" };
      expect((await app.inject(url)).json<{ state: string }>().state).toBe("missing");
      identity = { ...original, actor_id: "agent", actor_kind: "agent" };
      expect((await app.inject(url)).statusCode).toBe(403);
      expect((await app.inject("/api/v1/stars/environments")).statusCode).toBe(403);
    } finally {
      identity = original;
      await app.close();
    }
  });
});
