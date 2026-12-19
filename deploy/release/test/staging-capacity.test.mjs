import assert from "node:assert/strict";
import { test } from "node:test";
import { assessStagingCapacity } from "../staging-capacity.mjs";

const MiB = 1024 * 1024;
const now = Date.parse("2026-12-12T21:00:00Z");
const fixture = () => ({
  imageBytes: 762_407_178,
  archiveBytes: 200 * MiB,
  isolatedTargetDeclared: true,
  samples: [60_000, 30_000, 0].map((offset) => ({
    at_ms: now - offset,
    platform: "linux/amd64",
    cpu_count: 2,
    available_memory_bytes: 4096 * MiB,
    docker_free_bytes: 11 * 1024 * MiB,
    archive_free_bytes: 11 * 1024 * MiB
  }))
});

test("adequate fresh planning inputs never authorize deployment", () => {
  const report = assessStagingCapacity(fixture(), now);
  assert.equal(report.planning_inputs_passed, true);
  assert.equal(report.required_available_memory_bytes, 2052 * MiB);
  assert.equal(report.deployment_authorized, false);
  assert.equal(report.runtime_peak_measured, false);
  assert.equal(report.isolation_independently_verified, false);
});

test("historical single production observation does not justify staging", () => {
  const input = fixture();
  input.isolatedTargetDeclared = false;
  input.samples = [{ ...input.samples[0], available_memory_bytes: 1063 * MiB }];
  const report = assessStagingCapacity(input, now);
  assert.deepEqual(report.blockers, [
    "ISOLATION_NOT_DECLARED",
    "INSUFFICIENT_SAMPLE_WINDOW",
    "LOW_MEMORY"
  ]);
});

test("minimum sample, both filesystems, timestamp and platform are checked", () => {
  const input = fixture();
  input.samples[0].available_memory_bytes = 500 * MiB;
  input.samples[1].archive_free_bytes = 0;
  input.samples[2].platform = "linux/arm64";
  input.samples[2].at_ms = now + 1;
  assert.deepEqual(assessStagingCapacity(input, now).blockers, [
    "STALE_OR_FUTURE_SAMPLE",
    "UNSUPPORTED_PLATFORM",
    "LOW_MEMORY",
    "LOW_DISK"
  ]);
});

test("extra sidecar budgets increase required resources and malformed numbers fail", () => {
  const input = fixture();
  const report = assessStagingCapacity(
    { ...input, additionalRuntimeBytes: 512 * MiB, additionalDiskBytes: 100 * MiB },
    now
  );
  assert.equal(report.required_available_memory_bytes, 2564 * MiB);
  assert.throws(
    () => assessStagingCapacity({ ...input, imageBytes: Infinity }, now),
    /STAGING_CAPACITY_INPUT_INVALID/u
  );
  assert.throws(
    () => assessStagingCapacity({ ...input, imageBytes: Number.MAX_SAFE_INTEGER }, now),
    /STAGING_CAPACITY_OVERFLOW/u
  );
});
