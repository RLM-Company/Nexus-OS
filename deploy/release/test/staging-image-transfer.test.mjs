import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { recordTransfer, verifyTransfer } from "../staging-image-transfer.mjs";

const commit = "a".repeat(40);
const image = "sha256:" + "b".repeat(64);
const fixture = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "kosmora-transfer-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const build = {
    format: "kosmora-linux-x64-build-v1",
    commit,
    status: "ok",
    platform: "linux/amd64",
    image: { revision: commit, architecture: "amd64", os: "linux", digest: image, bytes: 42 }
  };
  writeFileSync(join(dir, "build.json"), JSON.stringify(build));
  writeFileSync(join(dir, "image.tar.gz"), "synthetic archive bytes; no Docker image here");
  return dir;
};

test("transfer binds build identity and exact archive bytes without authorizing import", async (t) => {
  const dir = fixture(t);
  const { receipt_sha256 } = await recordTransfer(dir, commit);
  assert.equal(
    receipt_sha256,
    createHash("sha256")
      .update(readFileSync(join(dir, "transfer.json")))
      .digest("hex")
  );
  const report = await verifyTransfer(dir, commit, receipt_sha256);
  assert.equal(report.image_id, image);
  assert.equal(report.archive_verified, true);
  assert.equal(report.image_loaded, false);
  assert.equal(report.deployment_authorized, false);
  await assert.rejects(recordTransfer(dir, commit), /EEXIST/u);
});

test("rejects a changed archive even if length is unchanged", async (t) => {
  const dir = fixture(t);
  const { receipt_sha256 } = await recordTransfer(dir, commit);
  const file = join(dir, "image.tar.gz");
  const bytes = readFileSync(file);
  bytes[0] ^= 1;
  writeFileSync(file, bytes);
  await assert.rejects(verifyTransfer(dir, commit, receipt_sha256), /TRANSFER_ARCHIVE_MISMATCH/u);
});

test("rejects altered build metadata and rehashed receipts without the independent anchor", async (t) => {
  const dir = fixture(t);
  const { receipt_sha256 } = await recordTransfer(dir, commit);
  const build = join(dir, "build.json");
  const original = readFileSync(build);
  writeFileSync(build, Buffer.concat([original, Buffer.from(" ")]));
  await assert.rejects(verifyTransfer(dir, commit, receipt_sha256), /TRANSFER_BUILD_MISMATCH/u);
  writeFileSync(build, original);
  const receipt = join(dir, "transfer.json");
  writeFileSync(receipt, Buffer.concat([readFileSync(receipt), Buffer.from(" ")]));
  await assert.rejects(verifyTransfer(dir, commit, receipt_sha256), /TRANSFER_RECEIPT_MISMATCH/u);
  await assert.rejects(verifyTransfer(dir, commit, undefined), /TRANSFER_ANCHOR_INVALID/u);
});

test("rejects wrong candidate or symlinked archive", async (t) => {
  const dir = fixture(t);
  await assert.rejects(recordTransfer(dir, "c".repeat(40)), /TRANSFER_BUILD_IDENTITY_INVALID/u);
  const { receipt_sha256 } = await recordTransfer(dir, commit);
  await assert.rejects(
    verifyTransfer(dir, "c".repeat(40), receipt_sha256),
    /TRANSFER_RECEIPT_INVALID/u
  );
  if (process.platform !== "win32") {
    const file = join(dir, "image.tar.gz");
    const replacement = join(dir, "replacement");
    writeFileSync(replacement, readFileSync(file));
    rmSync(file);
    symlinkSync(replacement, file);
    await assert.rejects(verifyTransfer(dir, commit, receipt_sha256), /TRANSFER_FILE_INVALID/u);
  }
});
