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
