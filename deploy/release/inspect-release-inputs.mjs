import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyBackup } from "../alpha/sqlite-backup.mjs";

const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const digest = (value) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/u.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const readReceipt = (file) => {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1048576)
    throw Error("RELEASE_RECEIPT_INVALID");
  return JSON.parse(readFileSync(file, "utf8"));
};

/** Offline operator preflight. Does not select an image, start containers,
 * touch the active database, call a provider or authorize deployment.
 * The caller must independently verify actual OCI identity and host capacity.
 */
export async function inspectReleaseInputs({
  releaseDirectory,
  expectedCommit,
  previousCommit,
  previousDigest,
  backupManifest,
  expectedBackupManifestSha256,
  availableDiskBytes,
  availableMemoryBytes
}) {
  if (
    !sha(expectedCommit) ||
    !sha(previousCommit) ||
    expectedCommit === previousCommit ||
    !digest(previousDigest) ||
    !/^[a-f0-9]{64}$/u.test(expectedBackupManifestSha256 ?? "") ||
    !positive(availableDiskBytes) ||
    !positive(availableMemoryBytes)
  )
    throw Error("RELEASE_PREFLIGHT_INPUT_INVALID");
  const source = readReceipt(join(releaseDirectory, "manifest.json"));
  const build = readReceipt(join(releaseDirectory, "build.json"));
  if (
    source.commit !== expectedCommit ||
    build.commit !== expectedCommit ||
    build.format !== "kosmora-linux-x64-build-v1" ||
    build.status !== "ok" ||
    build.platform !== "linux/amd64" ||
    build.image?.revision !== expectedCommit ||
    build.image?.architecture !== "amd64" ||
    build.image?.os !== "linux" ||
    !digest(build.image?.digest) ||
    build.image.digest === previousDigest ||
    !positive(build.image.bytes) ||
    !positive(source.source_bytes) ||
    !positive(build.requirements?.disk_bytes) ||
    !positive(build.requirements?.memory_bytes)
  )
    throw Error("RELEASE_BUILD_RECEIPT_MISMATCH");
  const diskMinimum = Math.ceil(build.image.bytes * 2.5 + source.source_bytes + 512 * 1024 * 1024);
  if (
    !positive(diskMinimum) ||
    build.requirements.disk_bytes < diskMinimum ||
    build.requirements.memory_bytes < 2 * 1024 * 1024 * 1024
  )
    throw Error("RELEASE_CAPACITY_RECEIPT_INVALID");
  const backup = await verifyBackup(backupManifest, expectedBackupManifestSha256);
  const requiredDisk = build.requirements.disk_bytes + backup.bytes;
  if (!positive(requiredDisk)) throw Error("RELEASE_CAPACITY_RECEIPT_INVALID");
  const blockers = [];
  if (availableDiskBytes < requiredDisk) blockers.push("LOW_DISK");
  if (availableMemoryBytes < build.requirements.memory_bytes) blockers.push("LOW_MEMORY");
  return {
    format: "kosmora.offline-release-inputs.v1",
    candidate_commit: expectedCommit,
    candidate_image_digest: build.image.digest,
    previous_commit: previousCommit,
    previous_image_digest: previousDigest,
    backup_sha256: backup.sha256,
    backup_manifest_sha256: expectedBackupManifestSha256,
    required_disk_bytes: requiredDisk,
    required_memory_bytes: build.requirements.memory_bytes,
    blockers,
    input_checks_passed: blockers.length === 0,
    host_capacity_independently_verified: false,
    image_independently_verified: false,
    backup_restore_rehearsed: false,
    deployment_authorized: false,
    production_deployed: false
  };
}
