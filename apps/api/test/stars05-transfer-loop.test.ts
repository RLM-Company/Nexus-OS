import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  StarsHandoffConflict,
  mergeReadyFiles,
  reconcileExternalEffect,
  verifyEnvironmentHandoff,
  type StarsEnvironmentHandoff,
  type StarsRunnerLease
} from "@cosmora/core";

import { executeIsolated, observeIsolated } from "../src/stars-isolated-environment.js";
import { createHandoffStore } from "../src/stars-environment-handoff-store.js";

const root = mkdtempSync(join(tmpdir(), "stars05-loop-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const lease = (
  id: string,
  kind: "local" | "remote",
  status: StarsRunnerLease["status"]
): StarsRunnerLease => ({
  lease_id: id,
  runner: kind,
  task_id: "task-loop",
  holder: kind === "local" ? "pc" : "cloud",
  expires_at: new Date(Date.now() + 3600000).toISOString(),
  heartbeat_at: null,
  status,
  artifacts: [],
  checkpoint: null
});

function makeHandoff(): StarsEnvironmentHandoff {
  return {
    format: "kosmora.stars-environment-handoff.v1",
    task_id: "task-loop",
    from: "local",
    to: "remote",
    source_lease_id: "l-pc",
    target_lease_id: "l-cloud",
    input_versions: { brief: "v1", materials: "v2" },
    ready_files: [],
    unfinished_operations: ["publish-result"],
    checkpoint: "step-1",
    external_effects: [{ operation_id: "publish-result", status: "unknown" }],
    permission_check: "granted",
    created_at: "2026-12-08T12:00:00.000Z"
  };
}

describe("Stars 05 full transfer loop", () => {
  it("real local task → checkpoint → verified handoff → continuation → crash → recovery", () => {
    const pcRoot = join(root, "pc");
    const cloudRoot = join(root, "cloud");
    const storeRoot = join(root, "handoffs");
    mkdirSync(pcRoot, { recursive: true });
    mkdirSync(cloudRoot, { recursive: true });

    // 1. A real bounded local execution writes durable artifacts and a checkpoint.
    const first = executeIsolated(pcRoot, {
      task_id: "task-loop",
      holder: "pc",
      goal: "prepare report",
      steps: ["collect", "verify"]
    });
    expect(first.completed).toBe(true);
    expect(
      observeIsolated(pcRoot, { task_id: "task-loop", holder: "pc", goal: "", steps: [] })?.status
    ).toBe("completed");
    const report = first.artifacts.find((a) => a.name === "report.txt")!;

    // 2. Handoff carries input versions, ready file and unfinished operation.
    let handoff = makeHandoff();
    handoff = mergeReadyFiles(handoff, [
      { name: report.name, sha256: report.sha256, bytes: report.bytes }
    ]);
    expect(handoff.ready_files).toHaveLength(1);

    // 3. Unknown external effect blocks continuation until verification.
    const source = lease("l-pc", "local", "active");
    const target = lease("l-cloud", "remote", "requested");
    expect(() =>
      verifyEnvironmentHandoff({ handoff, source, target, active: [source, target] })
    ).toThrow(StarsHandoffConflict);
    handoff = reconcileExternalEffect(handoff, "publish-result", "verified_not_done");

    // 4. Transfer leaves exactly one active lease for the task.
    const transferred = verifyEnvironmentHandoff({
      handoff,
      source,
      target,
      active: [source, target]
    });
    expect(transferred.source.status).toBe("cancelled");
    expect(transferred.target.status).toBe("active");
    expect(
      [transferred.source, transferred.target].filter((l) => l.status === "active")
    ).toHaveLength(1);

    // 5. Crash during transfer: durable record alone decides recovery.
    const store = createHandoffStore(storeRoot);
    store.prepare(handoff, handoff.created_at);
    store.markSourceCancelled("task-loop", "2026-12-08T12:01:00.000Z");
    // Simulated process restart: a brand-new store instance sees the same state.
    const recovered = createHandoffStore(storeRoot).recover("task-loop");
    expect(recovered?.state).toBe("source_cancelled");
    expect(recovered?.handoff.external_effects[0]?.status).toBe("verified_not_done");

    // 6. Continuation on the second environment completes remaining steps once.
    const resumed = executeIsolated(cloudRoot, {
      task_id: "task-loop",
      holder: "cloud",
      goal: "finalize publish",
      steps: ["publish-result"]
    });
    expect(resumed.completed).toBe(true);
    // Replaying the same post-handoff work is refused, not silently repeated.
    expect(() =>
      executeIsolated(cloudRoot, {
        task_id: "task-loop",
        holder: "cloud",
        goal: "finalize publish",
        steps: ["publish-result"]
      })
    ).toThrow("ALREADY_DONE");
    expect(store.recover("task-loop")?.handoff.ready_files).toHaveLength(1);
  });

  it("never allows two active executors for one step", () => {
    const source = lease("l-pc-2", "local", "active");
    const target = lease("l-cloud-2", "remote", "requested");
    const other = lease("l-other", "local", "active");
    const handoff = {
      ...makeHandoff(),
      source_lease_id: source.lease_id,
      target_lease_id: target.lease_id,
      external_effects: []
    };
    expect(() =>
      verifyEnvironmentHandoff({ handoff, source, target, active: [source, other, target] })
    ).toThrow("DOUBLE_LEASE");
  });
});
