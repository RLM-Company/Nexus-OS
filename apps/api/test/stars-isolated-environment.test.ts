import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  cleanupIsolated,
  describeIsolatedEnvironment,
  environmentWorkspace,
  executeIsolated,
  observeIsolated,
  StarsIsolatedError,
  type StarsIsolatedTask
} from "../src/stars-isolated-environment.js";

const root = mkdtempSync(join(tmpdir(), "stars-iso-env-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const task = (id: string): StarsIsolatedTask => ({
  task_id: id,
  holder: "owner-a",
  goal: "prepare a bounded report",
  steps: ["collect", "verify", "report"]
});

describe("isolated local Stars environment", () => {
  it("declares honest capabilities without desktop or browser", () => {
    const caps = describeIsolatedEnvironment(root);
    expect(caps.kind).toBe("local");
    expect(caps.available).toBe(true);
    expect(caps.supports).toMatchObject({
      workspace: true,
      checkpoint: true,
      observation: true,
      desktop: false,
      browser: false
    });
    expect(describeIsolatedEnvironment("").available).toBe(false);
  });

  it("executes steps in a dedicated workspace with a content-addressed artifact", () => {
    const result = executeIsolated(root, task("basic"));
    expect(result.completed).toBe(true);
    expect(result.workspace).toContain("stars-local");
    expect(result.artifacts.find((a) => a.name === "report.txt")?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(observeIsolated(root, task("basic"))?.status).toBe("completed");
  });

  it("cancels without completing later steps and keeps the checkpoint", () => {
    expect(() => executeIsolated(root, task("cancel"), { onStep: (index) => index !== 1 })).toThrow(
      StarsIsolatedError
    );
    const view = observeIsolated(root, task("cancel"));
    expect(view?.status).toBe("cancelled");
    expect(view?.completed_steps).toBe(1);
  });

  it("refuses limits and never re-runs a completed task", () => {
    expect(() =>
      executeIsolated(root, { ...task("limits"), steps: Array<string>(65).fill("x") })
    ).toThrow("LIMIT_EXCEEDED");
    executeIsolated(root, task("once"));
    expect(() => executeIsolated(root, task("once"))).toThrow("ALREADY_DONE");
  });

  it("separates workspaces by environment and cleans only its own task", () => {
    const local = environmentWorkspace(root, "local", "tenant-1");
    const remote = environmentWorkspace(root, "remote", "tenant-1");
    expect(local).not.toBe(remote);
    executeIsolated(root, task("cleanup"));
    expect(cleanupIsolated(root, "local", "cleanup")).toBe(true);
    expect(cleanupIsolated(root, "local", "../escape")).toBe(false);
  });
});

it("resumes only a confirmed cancellation for the identical holder and remaining steps", () => {
  const job = task("resume");
  expect(() => executeIsolated(root, job, { onStep: (i) => i !== 1 })).toThrow("CANCELLED");
  expect(() => executeIsolated(root, job)).toThrow("RESUME_REQUIRED");
  expect(observeIsolated(root, { ...job, holder: "other" })).toBeNull();
  for (const change of [
    { holder: "other" },
    { goal: "changed" },
    { steps: ["collect", "publish"] }
  ]) {
    expect(() => executeIsolated(root, { ...job, ...change }, { resumeCancelled: true })).toThrow(
      "INVALID_CHECKPOINT"
    );
  }
  const seen: number[] = [];
  const done = executeIsolated(root, job, {
    resumeCancelled: true,
    onStep: (i) => {
      expect(observeIsolated(root, job)?.completed_steps).toBe(i);
      seen.push(i);
    }
  });
  expect(seen).toEqual([1, 2]);
  expect(done.artifacts).toEqual(done.observation.artifacts);
  expect(done.observation.completed_steps).toBe(3);
});

it("excludes concurrent writers and cleanup and never repeats an uncertain callback", () => {
  const job = task("uncertain");
  expect(() =>
    executeIsolated(root, job, {
      onStep: () => {
        expect(() => executeIsolated(root, job)).toThrow("RECONCILIATION_REQUIRED");
        expect(() => cleanupIsolated(root, "local", job.task_id)).toThrow(
          "RECONCILIATION_REQUIRED"
        );
        throw Error("disconnected");
      }
    })
  ).toThrow("disconnected");
  expect(() => executeIsolated(root, job, { resumeCancelled: true })).toThrow(
    "RECONCILIATION_REQUIRED"
  );
  expect(cleanupIsolated(root, "local", job.task_id)).toBe(false);
});
