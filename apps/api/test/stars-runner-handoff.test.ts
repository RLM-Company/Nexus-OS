import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchIsolatedRunner, resumeIsolatedRunner } from "../src/stars-runner-adapter.js";
import { requestRunnerLease, StarsRunnerConflict, transferRunnerLease } from "@cosmora/core";

/** Two isolated runners (separate workspaces, separate lease sets) hand one
 * task over through the lease boundary. The checkpoint carries the exact
 * finished steps; device handles and credentials never travel. */
const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const task = {
  task_id: "task-transfer-1",
  holder: "agent-a",
  goal: "Перенос между исполнителями",
  steps: ["prepare", "verify", "publish"]
};

describe("task hand-off between two isolated runners", () => {
  it("worker A cancels at a step, worker B resumes the same task without duplicates", () => {
    const workspaceA = mkdtempSync(join(tmpdir(), "stars-runner-a-"));
    const workspaceB = mkdtempSync(join(tmpdir(), "stars-runner-b-"));
    roots.push(workspaceA, workspaceB);

    // Worker A leases the task locally and fails midway: checkpoint = [prepare].
    let leaseA = requestRunnerLease({
      lease_id: "lease-a",
      runner: "local",
      task_id: task.task_id,
      holder: task.holder,
      expires_at: new Date(Date.now() + 3600000).toISOString(),
      active: []
    });
    leaseA = { ...leaseA, status: "active" as const, checkpoint: null };
    expect(() =>
      requestRunnerLease({
        lease_id: "lease-b",
        runner: "remote",
        task_id: task.task_id,
        holder: task.holder,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        active: [leaseA]
      })
    ).toThrow(StarsRunnerConflict); // double lease while A is active

    try {
      dispatchIsolatedRunner(workspaceA, task, (index) => index !== 1);
      throw Error("EXPECTED_CANCEL");
    } catch (cause) {
      expect(cause).toBeInstanceOf(Error);
    }
    const carried = JSON.parse(
      readFileSync(join(workspaceA, "task-transfer-1", "checkpoint.json"), "utf8")
    ) as { task_id: string; completed: string[] };
    expect(carried.completed).toEqual(["prepare"]);

    // Hand-off through the lease boundary: the checkpoint copies verbatim but
    // device/credential fields are stripped by transferRunnerLease.
    const leaseB = requestRunnerLease({
      lease_id: "lease-b",
      runner: "remote",
      task_id: task.task_id,
      holder: "agent-b",
      expires_at: new Date(Date.now() + 3600000).toISOString(),
      active: []
    });
    const handoff = transferRunnerLease({
      source: leaseA,
      target: leaseB,
      active: [leaseA, leaseB],
      checkpoint: {
        ...carried,
        device_handle: "cursor-7",
        credentials: { token: "must-not-travel" },
        environment_payload: { dir: workspaceA }
      }
    });
    expect(handoff.source.status).toBe("cancelled");
    expect(handoff.target.status).toBe("active");
    expect(handoff.target.holder).toBe("agent-b");
    expect(JSON.stringify(handoff.checkpoint)).not.toContain("must-not-travel");
    const carriedKeys = Object.keys(handoff.checkpoint ?? {});
    expect(carriedKeys).not.toContain("device_handle");
    expect(carriedKeys).not.toContain("credentials");
    expect((handoff.checkpoint ?? {})["completed"]).toEqual(["prepare"]);

    // Worker B resumes from the transferred checkpoint in its own workspace and
    // finishes the remaining steps exactly once: no duplicate artifacts.
    const transferredTask = { ...task, holder: "agent-b" };
    expect(() => resumeIsolatedRunner(workspaceB, transferredTask)).toThrow("INVALID_CHECKPOINT");
    expect(() =>
      resumeIsolatedRunner(workspaceB, transferredTask, {
        transferred: { task_id: "another-task", completed: ["prepare"] }
      })
    ).toThrow("INVALID_CHECKPOINT");
    const seen: number[] = [];
    const done = resumeIsolatedRunner(workspaceB, transferredTask, {
      transferred: handoff.checkpoint,
      onStep: (index) => {
        seen.push(index);
      }
    });
    expect(done.completed).toBe(true);
    expect(done.artifacts).toHaveLength(1);
    expect(seen).toEqual([1, 2]);
    expect(readFileSync(join(done.workspace, "report.txt"), "utf8")).toBe(
      `${task.goal}\nprepare\nverify\npublish\n`
    );
    expect(JSON.parse(readFileSync(done.checkpoint, "utf8"))).toEqual({
      task_id: task.task_id,
      holder: "agent-b",
      completed: task.steps
    });

    // The finished task cannot be re-leased on either runner.
    expect(() =>
      requestRunnerLease({
        lease_id: "lease-c",
        runner: "local",
        task_id: task.task_id,
        holder: task.holder,
        expires_at: new Date(Date.now() + 3600000).toISOString(),
        active: [handoff.target]
      })
    ).toThrow(StarsRunnerConflict);
    expect(() => dispatchIsolatedRunner(workspaceB, transferredTask)).toThrow();
  });
});
