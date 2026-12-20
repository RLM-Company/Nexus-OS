import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createBackup } from "../../alpha/sqlite-backup.mjs";
import { inspectReleaseInputs } from "../inspect-release-inputs.mjs";

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kosmora-release-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, "fixture.sqlite");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE fixture (id INTEGER PRIMARY KEY); INSERT INTO fixture VALUES (1)");
  db.close();
  const backup = await createBackup(dbPath, join(root, "backups"));
  const releaseDirectory = join(root, "release");
  mkdirSync(releaseDirectory);
  const expectedCommit = "a".repeat(40);
  const previousCommit = "b".repeat(40);
  const previousDigest = "sha256:" + "b".repeat(64);
  const build = {
    format: "kosmora-linux-x64-build-v1",
    commit: expectedCommit,
    status: "ok",
    platform: "linux/amd64",
    image: {
      revision: expectedCommit,
      architecture: "amd64",
      os: "linux",
      digest: "sha256:" + "a".repeat(64),
      bytes: 1000
    },
    requirements: { disk_bytes: 600000000, memory_bytes: 2147483648 }
  };
  writeFileSync(
    join(releaseDirectory, "manifest.json"),
    JSON.stringify({ commit: expectedCommit, source_bytes: 1000 })
  );
  const writeBuild = (value) =>
    writeFileSync(join(releaseDirectory, "build.json"), JSON.stringify(value));
  writeBuild(build);
  const input = {
    releaseDirectory,
    expectedCommit,
    previousCommit,
    previousDigest,
    backupManifest: backup.manifestPath,
    expectedBackupManifestSha256: createHash("sha256")
      .update(readFileSync(backup.manifestPath))
      .digest("hex"),
    availableDiskBytes: 1000000000,
    availableMemoryBytes: 4294967296
  };
  return { input, build, writeBuild, backup };
}

test("offline input check verifies backup but cannot authorize a rollout", async (t) => {
  const { input, backup } = await fixture(t);
  const report = await inspectReleaseInputs(input);
  assert.equal(report.input_checks_passed, true);
  assert.equal(report.backup_sha256, backup.sha256);
  assert.equal(report.backup_manifest_sha256, input.expectedBackupManifestSha256);
  assert.equal(report.required_disk_bytes, 600000000 + backup.bytes);
  assert.equal(report.deployment_authorized, false);
  assert.equal(report.production_deployed, false);
  assert.equal(report.image_independently_verified, false);
  assert.equal(report.backup_restore_rehearsed, false);
  assert.ok(!JSON.stringify(report).includes(input.releaseDirectory));
});

test("rejects mismatched builds and refuses insufficient or malformed capacity", async (t) => {
  const { input, build, writeBuild } = await fixture(t);
  const report = await inspectReleaseInputs({
    ...input,
    availableDiskBytes: 1,
    availableMemoryBytes: 1
  });
  assert.deepEqual(report.blockers, ["LOW_DISK", "LOW_MEMORY"]);
  assert.equal(report.input_checks_passed, false);
  await assert.rejects(
    inspectReleaseInputs({ ...input, availableDiskBytes: NaN }),
    /INPUT_INVALID/
  );
  writeBuild({ ...build, requirements: { ...build.requirements, disk_bytes: 1 } });
  await assert.rejects(inspectReleaseInputs(input), /CAPACITY_RECEIPT_INVALID/);
  writeBuild({ ...build, image: { ...build.image, revision: input.previousCommit } });
  await assert.rejects(inspectReleaseInputs(input), /BUILD_RECEIPT_MISMATCH/);
});

test("rejects a tampered backup even with valid receipt metadata", async (t) => {
  const { input, backup } = await fixture(t);
  const manifest = JSON.parse(readFileSync(backup.manifestPath, "utf8"));
  writeFileSync(backup.manifestPath, JSON.stringify({ ...manifest, sha256: "0".repeat(64) }));
  await assert.rejects(inspectReleaseInputs(input), /checksum mismatch/);
});

test("release preflight requires an independently pinned backup manifest", async (t) => {
  const { input, backup } = await fixture(t);
  await assert.rejects(
    inspectReleaseInputs({ ...input, expectedBackupManifestSha256: undefined }),
    /RELEASE_PREFLIGHT_INPUT_INVALID/u
  );
  const manifest = JSON.parse(readFileSync(backup.manifestPath, "utf8"));
  manifest.created_at = "2099-01-01T00:00:00.000Z";
  writeFileSync(backup.manifestPath, JSON.stringify(manifest));
  await assert.rejects(inspectReleaseInputs(input), /SQLite backup manifest checksum mismatch/u);
});
