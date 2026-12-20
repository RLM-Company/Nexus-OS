import assert from "node:assert/strict";
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync
} from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { createContinuityBackup, restoreContinuityBackup } from "../alpha/continuity-backup.mjs";
import { inspectFixtureDatabase, readFixtureProof } from "./staging-application-fixture.mjs";

const sha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const regular = (path) => {
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && stat.nlink === 1);
};

export function requireEmptyDirectory(path) {
  assert.ok(lstatSync(path).isDirectory());
  assert.deepEqual(readdirSync(path), []);
}

async function capture(scratch) {
  requireEmptyDirectory("/output");
  const proof = readFixtureProof("/source/media");
  for (const name of ["staging.db", "staging.db-wal", "staging.db-shm"]) {
    const source = join("/source", name);
    if (name !== "staging.db" && !existsSync(source)) continue;
    regular(source);
    copyFileSync(source, join(scratch, name), constants.COPYFILE_EXCL);
  }
  cpSync("/source/media", join(scratch, "media"), {
    recursive: true,
    errorOnExist: true,
    force: false
  });
  inspectFixtureDatabase(join(scratch, "staging.db"));
  assert.deepEqual(readFixtureProof(join(scratch, "media")), proof);
  const backup = await createContinuityBackup({
    database: join(scratch, "staging.db"),
    artifacts: join(scratch, "media"),
    parent: "/output",
    offline: true
  });
  return {
    bundle_name: basename(backup.directory),
    manifest_sha256: backup.manifestSha256,
    fixture_artifact_sha256: proof.artifact_sha256,
    stopped_source_copied: true,
    production_data: false
  };
}

async function restore(scratch, expected) {
  assert.ok(sha(expected));
  requireEmptyDirectory("/target");
  const restored = await restoreContinuityBackup({
    bundle: "/input",
    parent: scratch,
    expectedManifestSha256: expected
  });
  const proof = readFixtureProof(restored.artifactDirectory);
  inspectFixtureDatabase(restored.databasePath);
  copyFileSync(restored.databasePath, "/target/staging.db", constants.COPYFILE_EXCL);
  cpSync(restored.artifactDirectory, "/target/media", {
    recursive: true,
    errorOnExist: true,
    force: false
  });
  inspectFixtureDatabase("/target/staging.db");
  assert.deepEqual(readFixtureProof("/target/media"), proof);
  return {
    manifest_sha256: expected,
    fixture_artifact_sha256: proof.artifact_sha256,
    restored_fresh_volume: true,
    database_integrity_verified: true,
    application_boot_verified: false,
    production_promotion_authorized: false
  };
}

if (process.argv[1]?.endsWith("/staging-application-recovery.mjs")) {
  assert.equal(process.env.KOSMORA_RECOVERY_REHEARSAL, "SYNTHETIC_OFFLINE_ONLY");
  assert.match(process.env.GITHUB_SHA ?? "", /^[a-f0-9]{40}$/u);
  const [action, expected, ...extra] = process.argv.slice(2);
  assert.equal(extra.length, 0);
  assert.ok((action === "capture" && expected === undefined) || action === "restore");
  const scratch = mkdtempSync(join(tmpdir(), "kosmora-recovery-"));
  try {
    const result = await (action === "capture" ? capture(scratch) : restore(scratch, expected));
    process.stdout.write(
      JSON.stringify({
        format: "kosmora.application-recovery-rehearsal.v1",
        commit: process.env.GITHUB_SHA,
        ...result
      }) + "\n"
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
