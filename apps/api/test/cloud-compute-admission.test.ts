import { openDatabase, runMigrations } from "@cosmora/db";
import { afterEach, expect, it } from "vitest";
import { CloudComputeAdmission } from "../src/account-settings/cloud-compute-admission.js";
import {
  entitlementCloud,
  grantPlanTerm,
  parseEntitlementPolicy
} from "../src/account-settings/entitlements.js";

const databases: ReturnType<typeof openDatabase>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const cloud = {
  max_concurrent: 1,
  max_cpu_millis: 1000,
  max_memory_mib: 1024,
  max_gpus: 1,
  max_duration_seconds: 60,
  monthly_cpu_millis_seconds: 120000,
  monthly_gpu_seconds: 120
};
const policy = parseEntitlementPolicy(
  JSON.stringify({
    default_plan: "base",
    plans: [
      { code: "base", version: 1, limits: [] },
      { code: "cloud", version: 1, limits: [], cloud }
    ]
  })
)!;
const time = "2026-12-01T12:00:00.000Z";
const later = "2026-12-01T12:10:00.000Z";
const digest = "a".repeat(64);
const pool = { cpu_millis: 1000, memory_mib: 1024, gpus: 1, concurrent: 1 };
const fixture = async () => {
  const db = openDatabase(":memory:");
  databases.push(db);
  await runMigrations(db);
  for (const owner of ["alice", "bob"])
    grantPlanTerm(db.sqlite, policy, {
      owner,
      source: "term-" + owner,
      plan: "cloud",
      startsAt: "2026-12-01T00:00:00.000Z",
      endsAt: "2027-01-01T00:00:00.000Z"
    });
  return { db, admission: new CloudComputeAdmission(db.sqlite, policy, pool) };
};
const request = (owner: string, lease_id: string) => ({
  owner,
  lease_id,
  cpu_millis: 1000,
  memory_mib: 1024,
  gpus: 1,
  duration_seconds: 60
});

it("fails closed without cloud rights and shares a physical pool across owners", async () => {
  const { db, admission } = await fixture();
  expect(() => admission.reserve(request("other", "none"), time)).toThrow("CLOUD_PLAN_LIMIT");
  expect(() =>
    admission.reserve({ ...request("alice", "oversized"), memory_mib: 2048 }, time)
  ).toThrow("CLOUD_PLAN_LIMIT");
  expect(admission.reserve(request("alice", "first"), time)).toEqual({
    lease_id: "first",
    expires_at: "2026-12-01T12:01:00.000Z",
    dispatch_authorized: false
  });
  expect(() => admission.reserve(request("alice", "second"), time)).toThrow("CLOUD_PLAN_LIMIT");
  expect(() => admission.reserve(request("bob", "second"), time)).toThrow("CLOUD_POOL_LIMIT");
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_cloud_compute_admissions").get()?.n).toBe(
    1
  );
});

it("does not release uncertain or expired leases after restart, nor allow duplicate dispatch", async () => {
  const { db, admission } = await fixture();
  admission.reserve(request("alice", "first"), time);
  admission.markUncertain("alice", "first");
  const restarted = new CloudComputeAdmission(db.sqlite, policy, pool);
  expect(() => restarted.reserve(request("bob", "second"), later)).toThrow("CLOUD_POOL_LIMIT");
  expect(() => restarted.recordVerifiedStop("bob", "first", digest, later)).toThrow(
    "CLOUD_LEASE_CONFLICT"
  );
  expect(() => restarted.recordVerifiedStop("alice", "first", "not-a-digest", later)).toThrow(
    "CLOUD_STOP_EVIDENCE_INVALID"
  );
  restarted.recordVerifiedStop("alice", "first", digest, later);
  expect(() => restarted.reserve(request("alice", "first"), later)).toThrow(
    "CLOUD_LEASE_ALREADY_ADMITTED"
  );
  restarted.reserve(request("alice", "second"), later);
  restarted.recordVerifiedStop("alice", "second", digest, later);
  expect(() => restarted.reserve(request("alice", "third"), later)).toThrow("CLOUD_MONTHLY_LIMIT");
  expect(restarted.reserve(request("bob", "third"), later).dispatch_authorized).toBe(false);
  expect(entitlementCloud(db.sqlite, "alice", policy, "2027-01-01T00:00:00.000Z")).toBeNull();
});

it("preserves frozen cloud terms and rejects malformed configuration", async () => {
  const { db } = await fixture();
  expect(entitlementCloud(db.sqlite, "alice", policy, time)).toEqual(cloud);
  const changed = parseEntitlementPolicy(
    JSON.stringify({ default_plan: "base", plans: [{ code: "base", version: 2, limits: [] }] })
  )!;
  expect(entitlementCloud(db.sqlite, "alice", changed, time)).toEqual(cloud);
  expect(() =>
    parseEntitlementPolicy(
      JSON.stringify({
        default_plan: "base",
        plans: [{ code: "base", version: 1, limits: [], cloud: { ...cloud, max_gpus: -1 } }]
      })
    )
  ).toThrow("INVALID_ENTITLEMENT_POLICY");
});
