import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statfsSync } from "node:fs";
import { availableParallelism, platform } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assessStagingCapacity } from "./staging-capacity.mjs";
import { verifyTransfer } from "./staging-image-transfer.mjs";
import { verifyOfflineStaging } from "./verify-offline-staging.mjs";

const composeFile = fileURLToPath(new URL("./compose.offline-staging.yaml", import.meta.url));
const sha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const projectName = (value) =>
  typeof value === "string" && /^kosmora-staging-[a-z0-9]{8,32}$/u.test(value);
const infoFormat = [
  "{{json .ID}}",
  "{{json .OSType}}",
  "{{json .Architecture}}",
  "{{json .NCPU}}",
  "{{json .DockerRootDir}}"
].join("\n");

// All commands are read-only Docker requests to the explicit local socket.
// Do not inherit DOCKER_HOST/CONTEXT, Compose overrides, proxies or credentials.
const localDocker = (args, image) => {
  if (
    platform() !== "linux" ||
    existsSync("/.dockerenv") ||
    existsSync("/run/.containerenv") ||
    !lstatSync("/var/run/docker.sock").isSocket()
  )
    throw Error("STAGING_NATIVE_LINUX_HOST_REQUIRED");
  try {
    return execFileSync("docker", ["--host", "unix:///var/run/docker.sock", ...args], {
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/",
        LANG: "C",
        ...(image ? { KOSMORA_STAGING_IMAGE: image } : {})
      },
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();
  } catch {
    // No Docker stderr or host paths in the sanitized receipt.
    throw Error("STAGING_DOCKER_READ_FAILED");
  }
};

const readDaemon = (docker) => {
  const values = docker(["info", "--format", infoFormat]).split("\n").map(JSON.parse);
  const [id, os, arch, cpus, root] = values;
  if (
    values.length !== 5 ||
    typeof id !== "string" ||
    !id.trim() ||
    !Number.isSafeInteger(cpus) ||
    cpus < 1 ||
    typeof root !== "string" ||
    !isAbsolute(root) ||
    typeof os !== "string" ||
    typeof arch !== "string"
  )
    throw Error("STAGING_DAEMON_IDENTITY_INVALID");
  return {
    fingerprint: createHash("sha256").update(id).digest("hex"),
    platform: os + "/" + (arch === "x86_64" ? "amd64" : arch === "aarch64" ? "arm64" : arch),
    cpus,
    root
  };
};

export function getStagingDaemonIdentity(docker = localDocker) {
  const { fingerprint, platform, cpus } = readDaemon(docker);
  return { daemon_fingerprint: fingerprint, platform, cpu_count: cpus };
}

export function parseAvailableMemory(meminfo) {
  const matches = [...meminfo.matchAll(/^MemAvailable:\s+(\d+)\s+kB\s*$/gmu)];
  const bytes = Number(matches[0]?.[1]) * 1024;
  if (matches.length !== 1 || !Number.isSafeInteger(bytes) || bytes < 0)
    throw Error("STAGING_MEMORY_SAMPLE_INVALID");
  return bytes;
}

const freeBytes = (path) => {
  const fs = statfsSync(path, { bigint: true });
  const result = fs.bavail * fs.bsize;
  if (result < 0n || result > BigInt(Number.MAX_SAFE_INTEGER))
    throw Error("STAGING_DISK_SAMPLE_INVALID");
  return Number(result);
};

const readHost = (daemon, directory) => ({
  platform: daemon.platform,
  cpu_count: Math.min(daemon.cpus, availableParallelism()),
  available_memory_bytes: parseAvailableMemory(readFileSync("/proc/meminfo", "utf8")),
  docker_free_bytes: freeBytes(daemon.root),
  archive_free_bytes: freeBytes(directory)
});

const collision = (docker, project) => {
  const label = "label=com.docker.compose.project=" + project;
  const lists = [
    [
      ["ps", "-aq", "--filter", label],
      ["ps", "-a", "--format", "{{.Names}}"]
    ],
    [
      ["volume", "ls", "-q", "--filter", label],
      ["volume", "ls", "--format", "{{.Name}}"]
    ],
    [
      ["network", "ls", "-q", "--filter", label],
      ["network", "ls", "--format", "{{.Name}}"]
    ]
  ];
  for (const [labelArgs, nameArgs] of lists) {
    if (docker(labelArgs).trim()) return true;
    if (
      docker(nameArgs)
        .split("\n")
        .some(
          (name) =>
            name === project || name.startsWith(project + "_") || name.startsWith(project + "-")
        )
    )
      return true;
  }
  return false;
};

const defaultDependencies = {
  docker: localDocker,
  host: readHost,
  clock: Date.now,
  wait: sleep,
  transfer: verifyTransfer
};

/** Prepare a sanitized, read-only operator receipt. It cannot load an image,
 * create a network/volume, start a process, or authorize deployment.
 * Fingerprints must be collected separately from the independently approved
 * production and staging hosts. A different daemon does not itself prove VM isolation.
 */
export async function inspectStagingTarget(input, dependencies = {}) {
  const { docker, host, clock, wait, transfer } = { ...defaultDependencies, ...dependencies };
  if (
    !input ||
    !projectName(input.project) ||
    typeof input.transferDirectory !== "string" ||
    !isAbsolute(input.transferDirectory) ||
    !sha(input.productionDaemonFingerprint) ||
    !sha(input.approvedTargetDaemonFingerprint) ||
    !sha(input.receiptSha256) ||
    input.isolatedTargetDeclared !== true
  )
    throw Error("STAGING_TARGET_INPUT_INVALID");
  if (input.productionDaemonFingerprint === input.approvedTargetDaemonFingerprint)
    throw Error("STAGING_PRODUCTION_DAEMON_REFUSED");

  const assertTarget = () => {
    const current = readDaemon(docker);
    if (current.fingerprint === input.productionDaemonFingerprint)
      throw Error("STAGING_PRODUCTION_DAEMON_REFUSED");
    if (current.fingerprint !== input.approvedTargetDaemonFingerprint)
      throw Error("STAGING_TARGET_DAEMON_MISMATCH");
    return current;
  };

  assertTarget();
  if (collision(docker, input.project)) throw Error("STAGING_PROJECT_ALREADY_EXISTS");
  const directory = realpathSync(input.transferDirectory);
  const image = await transfer(directory, input.commit, input.receiptSha256);
  if (!/^sha256:[a-f0-9]{64}$/u.test(image.image_id ?? ""))
    throw Error("STAGING_TRANSFER_IMAGE_INVALID");
  const samples = [];
  for (let i = 0; i < 3; i++) {
    const daemon = assertTarget();
    samples.push({ ...host(daemon, directory), at_ms: clock() });
    if (i < 2) await wait(30_000);
  }
  const capacity = assessStagingCapacity(
    {
      imageBytes: image.image_bytes,
      archiveBytes: image.archive_bytes,
      isolatedTargetDeclared: true,
      additionalRuntimeBytes: input.additionalRuntimeBytes,
      additionalDiskBytes: input.additionalDiskBytes,
      samples
    },
    clock()
  );
  assertTarget();
  if (collision(docker, input.project)) throw Error("STAGING_PROJECT_ALREADY_EXISTS");
  const config = docker(
    [
      "compose",
      "--project-name",
      input.project,
      "--env-file",
      "/dev/null",
      "-f",
      composeFile,
      "config",
      "--format",
      "json"
    ],
    image.image_id
  );
  verifyOfflineStaging(JSON.parse(config), image.image_id, input.project);
  assertTarget();
  if (collision(docker, input.project)) throw Error("STAGING_PROJECT_ALREADY_EXISTS");
  assertTarget();
  return {
    format: "kosmora.staging-target-preflight.v1",
    commit: input.commit,
    image_id: image.image_id,
    receipt_sha256: input.receiptSha256,
    target_daemon_fingerprint: input.approvedTargetDaemonFingerprint,
    project: input.project,
    distinct_daemon_observed: true,
    archive_verified: true,
    fresh_project_observed: true,
    offline_compose_structure_verified: true,
    samples,
    capacity,
    readiness_inputs_passed: capacity.planning_inputs_passed,
    physical_isolation_independently_verified: false,
    image_loaded: false,
    production_deployed: false,
    deployment_authorized: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [action, file, ...extra] = process.argv.slice(2);
    if (action === "identity" && file === undefined) {
      process.stdout.write(JSON.stringify(getStagingDaemonIdentity(), null, 2) + "\n");
    } else if (action === "preflight" && file && !extra.length) {
      const report = await inspectStagingTarget(JSON.parse(readFileSync(file, "utf8")));
      process.stdout.write(JSON.stringify(report, null, 2) + "\n");
      if (!report.readiness_inputs_passed) process.exitCode = 1;
    } else throw Error("STAGING_TARGET_ARGUMENTS_INVALID");
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    process.stderr.write(
      (/^STAGING_[A-Z0-9_]+$/u.test(code) ? code : "STAGING_TARGET_CHECK_FAILED") + "\n"
    );
    process.exitCode = 1;
  }
}
