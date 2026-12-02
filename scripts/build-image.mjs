import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { verifyGitSource, verifySourceRelease } from "../deploy/release/verify-source.mjs";

const root = resolve(import.meta.dirname, "..");
const stages = [
  "verify-source",
  "verify-toolchain",
  "docker-build",
  "inspect-image",
  "cleanup",
  "record"
];
const rollback =
  "bash deploy/release/deploy-release.sh --rollback <previous-image-digest> <previous-db-snapshot>";
const execute = (command, args, options) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options
  });

/** Build only; never selects an image for a running service or changes its data. */
export function buildImage({ releaseDir, expectedCommit, failAt, run = execute }) {
  if (!isAbsolute(releaseDir)) throw Error("RELEASE_DIRECTORY_MUST_BE_ABSOLUTE");
  releaseDir = realpathSync(releaseDir);
  if (failAt !== undefined && !stages.includes(failAt)) throw Error("BUILD_STAGE_INVALID");
  if (expectedCommit !== undefined && !/^[a-f0-9]{40}$/u.test(expectedCommit))
    throw Error("RELEASE_COMMIT_INVALID");
  const buildPath = join(releaseDir, "build.json"),
    lockPath = join(releaseDir, ".image-build.lock");
  let lock,
    context,
    started = false,
    activeStage = "verify-source";
  const progress = {
    format: "kosmora-linux-x64-build-v1",
    release: null,
    commit: null,
    platform: "linux/amd64",
    status: "started",
    failed_stage: null,
    stages: [],
    image: null,
    requirements: null,
    rollback_command: rollback
  };
  const record = () => {
    const temporary = join(releaseDir, `.build-${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify(progress, null, 2) + "\n", { flag: "wx" });
      renameSync(temporary, buildPath);
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  };
  const stage = (name, state, detail = {}) => {
    activeStage = name;
    progress.stages.push({ stage: name, state, at: new Date().toISOString(), ...detail });
    record();
    if (failAt === name && state === "start") throw Error("BUILD_INJECTED_FAILURE");
  };
  const cleanupContext = () => {
    if (!context) return;
    const target = resolve(context);
    if (dirname(target) !== releaseDir || !basename(target).startsWith("context-"))
      throw Error("BUILD_CLEANUP_PATH_INVALID");
    rmSync(target, { recursive: true, force: true });
    context = undefined;
  };
  try {
    lock = openSync(lockPath, "wx", 0o600);
    writeFileSync(lock, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }));
    // A retry must not destroy the successful image receipt used for rollback.
    if (existsSync(buildPath) && JSON.parse(readFileSync(buildPath, "utf8")).status === "ok")
      throw Error("BUILD_ALREADY_COMPLETE");
    started = true;
    stage("verify-source", "start");
    const { manifest, files, archivePath } = verifySourceRelease(releaseDir, expectedCommit);
    progress.release = manifest.label;
    progress.commit = manifest.commit;
    const tree = run("git", ["ls-tree", "-r", "-z", manifest.commit]);
    verifyGitSource(files, tree, run("git", ["rev-parse", "--show-object-format"]).trim());
    stage("verify-source", "ok", { files: files.length, archive_sha256: manifest.archive.sha256 });
    stage("verify-toolchain", "start");
    const version = run("docker", ["version", "--format", "{{.Server.Version}}"]).trim();
    stage("verify-toolchain", "ok", { docker_server: version });
    stage("docker-build", "start");
    const tag = `cosmora-alpha-app:${manifest.commit.slice(0, 12)}`;
    context = mkdtempSync(join(releaseDir, "context-"));
    run("tar", ["-xzf", archivePath, "-C", context, "--strip-components=1"]);
    run(
      "docker",
      [
        "build",
        "--platform",
        "linux/amd64",
        "--label",
        `org.opencontainers.image.revision=${manifest.commit}`,
        "--label",
        `org.opencontainers.image.source=${manifest.label}`,
        "--tag",
        tag,
        "--file",
        "deploy/alpha/Dockerfile",
        "."
      ],
      { cwd: context, stdio: "inherit" }
    );
    stage("docker-build", "ok", { tag });
    stage("inspect-image", "start");
    const inspected = run("docker", [
      "image",
      "inspect",
      "--format",
      '{{.Id}} {{.Size}} {{.Architecture}} {{.Os}} {{index .Config.Labels "org.opencontainers.image.revision"}}',
      tag
    ]).trim();
    const [digest, rawSize, architecture, os, revision] = inspected.split(/\s+/u),
      size = Number(rawSize);
    if (
      !/^sha256:[a-f0-9]{64}$/u.test(digest ?? "") ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      architecture !== "amd64" ||
      os !== "linux" ||
      revision !== manifest.commit
    )
      throw Error("BUILD_IMAGE_IDENTITY_INVALID");
    stage("inspect-image", "ok", { digest, size, architecture, os, revision });
    stage("cleanup", "start");
    cleanupContext();
    stage("cleanup", "ok");
    stage("record", "start");
    progress.image = { digest, bytes: size, tag, architecture, os, revision };
    progress.requirements = {
      disk_bytes: Math.ceil(size * 2.5 + manifest.source_bytes + 512 * 1024 * 1024),
      memory_bytes: 2 * 1024 * 1024 * 1024,
      note: "Build sizing estimate, not a measured runtime capacity guarantee."
    };
    progress.status = "ok";
    stage("record", "ok");
    return progress;
  } catch (error) {
    if (started) {
      progress.status = "failed";
      progress.failed_stage = activeStage;
      progress.reason_code =
        error instanceof Error && /^[A-Z][A-Z0-9_]+$/u.test(error.message)
          ? error.message
          : "BUILD_STAGE_FAILED";
      progress.stages.push({ stage: activeStage, state: "failed", at: new Date().toISOString() });
      record();
    }
    throw error;
  } finally {
    try {
      cleanupContext();
    } finally {
      if (lock !== undefined) {
        closeSync(lock);
        unlinkSync(lockPath);
      }
    }
  }
}

export function parseBuildArgs(args) {
  const names = new Map([
    ["--release", "releaseDir"],
    ["--expected-commit", "expectedCommit"],
    ["--fail-at", "failAt"]
  ]);
  const result = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = names.get(args[index]),
      value = args[index + 1];
    if (!name || name in result || !value || value.startsWith("--"))
      throw Error("BUILD_ARGUMENTS_INVALID");
    result[name] = value;
  }
  if (!result.releaseDir)
    throw Error(
      "Usage: build-image.mjs --release <absolute-dir> [--expected-commit <SHA>] [--fail-at stage]"
    );
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.stdout.write(
      JSON.stringify(buildImage(parseBuildArgs(process.argv.slice(2))), null, 2) + "\n"
    );
  } catch (error) {
    process.stderr.write((error instanceof Error ? error.message : "BUILD_FAILED") + "\n");
    process.exitCode = 1;
  }
}
