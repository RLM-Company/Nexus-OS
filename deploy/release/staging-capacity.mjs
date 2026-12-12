import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const MiB = 1024 * 1024;
const nonnegative = (n) => Number.isSafeInteger(n) && n >= 0;
const positive = (n) => nonnegative(n) && n > 0;
const safeSum = (...values) => {
  const total = values.reduce((a, b) => a + b, 0);
  if (!nonnegative(total)) throw Error("STAGING_CAPACITY_OVERFLOW");
  return total;
};

/** Conservative planning guard for an already-built core API/Web candidate.
 * Operator-supplied observations are not host attestation or measured load.
 * Full Studio, search, executor and reader capacity must be measured separately.
 */
export function assessStagingCapacity(input, now = Date.now()) {
  const { imageBytes, archiveBytes, samples, isolatedTargetDeclared } = input;
  const additionalRuntimeBytes = input.additionalRuntimeBytes ?? 0;
  const additionalDiskBytes = input.additionalDiskBytes ?? 0;
  if (
    !positive(imageBytes) ||
    !positive(archiveBytes) ||
    !nonnegative(additionalRuntimeBytes) ||
    !nonnegative(additionalDiskBytes) ||
    !nonnegative(now) ||
    typeof isolatedTargetDeclared !== "boolean" ||
    !Array.isArray(samples) ||
    samples.length < 1 ||
    samples.length > 60
  )
    throw Error("STAGING_CAPACITY_INPUT_INVALID");

  // Planning floors based on the previous API/Web limits (900/640 MiB),
  // plus 512 MiB host reserve. Not claims of measured peak memory.
  const runtimeFloor = safeSum(900 * MiB, 640 * MiB, additionalRuntimeBytes);
  const memoryFloor = safeSum(runtimeFloor, 512 * MiB);
  const diskFloor = safeSum(
    Math.ceil(imageBytes * 2.5),
    archiveBytes,
    512 * MiB,
    additionalDiskBytes
  );
  for (const sample of samples) {
    if (
      !sample ||
      !nonnegative(sample.at_ms) ||
      !nonnegative(sample.available_memory_bytes) ||
      !nonnegative(sample.docker_free_bytes) ||
      !nonnegative(sample.archive_free_bytes) ||
      !positive(sample.cpu_count) ||
      typeof sample.platform !== "string"
    )
      throw Error("STAGING_CAPACITY_SAMPLE_INVALID");
  }
  const times = samples.map((s) => s.at_ms);
  const minimum = (key) => Math.min(...samples.map((s) => s[key]));
  const blockers = [];
  if (!isolatedTargetDeclared) blockers.push("ISOLATION_NOT_DECLARED");
  if (
    samples.length < 3 ||
    new Set(times).size !== samples.length ||
    Math.max(...times) - Math.min(...times) < 60_000
  )
    blockers.push("INSUFFICIENT_SAMPLE_WINDOW");
  if (Math.min(...times) < now - 15 * 60_000 || Math.max(...times) > now)
    blockers.push("STALE_OR_FUTURE_SAMPLE");
  if (samples.some((s) => s.platform !== "linux/amd64")) blockers.push("UNSUPPORTED_PLATFORM");
  if (minimum("cpu_count") < 2) blockers.push("LOW_CPU");
  if (minimum("available_memory_bytes") < memoryFloor) blockers.push("LOW_MEMORY");
  // Check both paths against the full conservative budget, including the case
  // where Docker's data-root and the archive share one filesystem.
  if (minimum("docker_free_bytes") < diskFloor || minimum("archive_free_bytes") < diskFloor)
    blockers.push("LOW_DISK");
  return {
    format: "kosmora.staging-capacity.v1",
    scope: "prebuilt_core_api_web_planning_only",
    sample_count: samples.length,
    required_available_memory_bytes: memoryFloor,
    required_free_disk_bytes: diskFloor,
    minimum_available_memory_bytes: minimum("available_memory_bytes"),
    minimum_docker_free_bytes: minimum("docker_free_bytes"),
    minimum_archive_free_bytes: minimum("archive_free_bytes"),
    blockers,
    planning_inputs_passed: blockers.length === 0,
    isolation_independently_verified: false,
    runtime_peak_measured: false,
    full_studio_capacity_verified: false,
    deployment_authorized: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw Error("Use staging-capacity.mjs <sanitized-inventory.json>");
  const report = assessStagingCapacity(JSON.parse(readFileSync(process.argv[2], "utf8")));
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.planning_inputs_passed) process.exitCode = 1;
}
