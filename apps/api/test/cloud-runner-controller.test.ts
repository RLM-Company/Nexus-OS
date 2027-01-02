import { mkdtempSync, rmSync, unlinkSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StarsLocalProcess } from "../src/stars-local-process.js";
import { openDatabase, runMigrations } from "@cosmora/db";
import { afterEach, expect, it, vi } from "vitest";
import { CloudComputeAdmission } from "../src/account-settings/cloud-compute-admission.js";
import { CloudRunnerController } from "../src/account-settings/cloud-runner-controller.js";
import { parseEntitlementPolicy } from "../src/account-settings/entitlements.js";

const databases: ReturnType<typeof openDatabase>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
const fixture = async () => {
  const db = openDatabase(":memory:");
  databases.push(db);
  await runMigrations(db);
  const policy = parseEntitlementPolicy(
    JSON.stringify({
      default_plan: "fixture",
      plans: [
        {
          code: "fixture",
          version: 1,
          limits: [],
          cloud: {
            max_concurrent: 1,
            max_cpu_millis: 1000,
            max_memory_mib: 1024,
            max_gpus: 0,
            max_duration_seconds: 60,
            monthly_cpu_millis_seconds: 120000,
            monthly_gpu_seconds: 0
          }
        }
      ]
    })
  );
  const admission = () =>
    new CloudComputeAdmission(db.sqlite, policy, {
      cpu_millis: 1000,
      memory_mib: 1024,
      gpus: 0,
      concurrent: 1
    });
  const request = {
    owner: "alice",
    lease_id: "lease-1",
    cpu_millis: 1000,
    memory_mib: 1024,
    gpus: 0,
    duration_seconds: 60
  };
  return { db, admission, request };
};

it("does not replay an uncertain start and reconciles only exact stop evidence", async () => {
  const { admission, request } = await fixture();
  let time = "2026-12-01T12:00:00.000Z";
  const start = vi.fn(async () => {
    await Promise.resolve();
    throw Error("fixture transport timeout");
  });
  const verifyStopped = vi.fn(async () =>
    Promise.resolve({
      owner: "bob",
      lease_id: request.lease_id,
      stopped: true as const,
      evidence_sha256: "a".repeat(64)
    })
  );
  const controller = new CloudRunnerController(
    admission(),
    { start, verifyStopped },
    () => true,
    () => time
  );
  await expect(controller.dispatch(request)).rejects.toThrow("fixture transport timeout");
  time = "2026-12-01T12:10:00.000Z";
  const restarted = new CloudRunnerController(
    admission(),
    { start, verifyStopped },
    () => true,
    () => time
  );
  await expect(restarted.dispatch(request)).rejects.toThrow("CLOUD_LEASE_ALREADY_ADMITTED");
  await expect(
    restarted.dispatch({ ...request, owner: "bob", lease_id: "lease-2" })
  ).rejects.toThrow("CLOUD_POOL_LIMIT");
  expect(start).toHaveBeenCalledTimes(1);
  expect(await restarted.reconcileStopped("alice", request.lease_id)).toBe(false);
  verifyStopped.mockResolvedValueOnce({
    owner: "alice",
    lease_id: request.lease_id,
    stopped: true,
    evidence_sha256: "a".repeat(64)
  });
  expect(await restarted.reconcileStopped("alice", request.lease_id)).toBe(true);
});

it("denies a stopped context before admission and never calls the adapter", async () => {
  const { db, admission, request } = await fixture();
  const start = vi.fn(() => Promise.resolve());
  const controller = new CloudRunnerController(
    admission(),
    { start, verifyStopped: () => Promise.resolve(null) },
    () => false
  );
  await expect(controller.dispatch(request)).rejects.toThrow("CLOUD_DISPATCH_DENIED");
  expect(start).not.toHaveBeenCalled();
  expect(
    db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_cloud_compute_admissions").get()?.n
  ).toBe(0);
});

const localTest = it.runIf(process.platform === "linux");
const localTask = (owner: string) => ({
  holder: owner,
  task_id: "assemble",
  goal: "Prepare a report",
  steps: ["assemble", "verify"]
});

localTest(
  "runs a Linux process under admission and reconciles only a durable matching exit",
  async () => {
    const { request, admission } = await fixture();
    const root = mkdtempSync(join(tmpdir(), "stars-host-"));
    try {
      expect(StarsLocalProcess.available()).toBe(true);
      const host = new StarsLocalProcess(root, localTask);
      const controller = new CloudRunnerController(admission(), host, () => true);
      await expect(controller.dispatch(request)).resolves.toMatchObject({
        start_acknowledged: true,
        termination_verified: false
      });
      const restarted = new StarsLocalProcess(root, localTask);
      const view = restarted.observe(request.owner, request.lease_id);
      expect(view).toMatchObject({
        status: "completed",
        completed_steps: 2
      });
      expect(view?.artifacts.some((a) => a.name === "report.txt")).toBe(true);
      expect(restarted.observe("bob", request.lease_id)).toBeNull();
      expect(await restarted.verifyStopped("bob", request.lease_id)).toBeNull();
      const after = new CloudRunnerController(admission(), restarted, () => true);
      expect(await after.reconcileStopped(request.owner, request.lease_id)).toBe(true);
      const late = { ...request, expires_at: new Date(Date.now() + 30000).toISOString() };
      await expect(restarted.start(late)).rejects.toThrow("EEXIST");
      await expect(restarted.start({ ...late, lease_id: "another" })).rejects.toThrow("EEXIST");
      expect(restarted.requestStop(request.owner, request.lease_id)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);

localTest(
  "cancels a local process at a step boundary and never infers an exit from checkpoints",
  async () => {
    const { request, admission } = await fixture();
    const root = mkdtempSync(join(tmpdir(), "stars-host-"));
    try {
      const host = new StarsLocalProcess(root, localTask);
      const controller = new CloudRunnerController(admission(), host, () => true);
      const started = controller.dispatch(request);
      expect(host.requestStop("bob", request.lease_id)).toBe(false);
      expect(host.requestStop(request.owner, request.lease_id)).toBe(true);
      expect(await host.verifyStopped(request.owner, request.lease_id)).toBeNull();
      await started;
      expect(host.observe(request.owner, request.lease_id)).toMatchObject({
        status: "cancelled",
        completed_steps: 0
      });
      expect(await host.verifyStopped(request.owner, request.lease_id)).not.toBeNull();
      const slot = readdirSync(root).find((name) => name.startsWith("lease-"))!;
      unlinkSync(join(root, slot, "stopped.json"));
      expect(await controller.reconcileStopped(request.owner, request.lease_id)).toBe(false);
      await expect(controller.dispatch({ ...request, lease_id: "another" })).rejects.toThrow(
        "CLOUD_PLAN_LIMIT"
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);

localTest(
  "rejects foreign tasks, unsupported hardware and expired allocations before spawning",
  async () => {
    const { request } = await fixture();
    const root = mkdtempSync(join(tmpdir(), "stars-host-"));
    try {
      const host = new StarsLocalProcess(root, () => localTask("bob"));
      const valid = { ...request, expires_at: new Date(Date.now() + 30000).toISOString() };
      await expect(host.start(valid)).rejects.toThrow("STARS_INVALID_TASK");
      for (const override of [
        { gpus: 1 },
        { memory_mib: 128 },
        { cpu_millis: 500 },
        { expires_at: new Date(0).toISOString() }
      ])
        await expect(host.start({ ...valid, ...override })).rejects.toThrow(
          "STARS_UNSUPPORTED_ALLOCATION"
        );
      expect(readdirSync(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
);
