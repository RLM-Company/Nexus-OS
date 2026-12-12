import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sha = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const commitSha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const digest = (value) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/u.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const regular = (file, max = Number.MAX_SAFE_INTEGER) => {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size <= 0n || stat.size > BigInt(max))
    throw Error("TRANSFER_FILE_INVALID");
  return stat;
};
const fingerprint = (stat) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
const readSmall = (file) => {
  const before = regular(file, 1024 * 1024);
  const bytes = readFileSync(file);
  if (fingerprint(before) !== fingerprint(regular(file, 1024 * 1024)))
    throw Error("TRANSFER_FILE_CHANGED");
  return bytes;
};
const readArchive = async (file) => {
  const before = regular(file);
  const checksum = createHash("sha256");
  for await (const chunk of createReadStream(file)) checksum.update(chunk);
  if (fingerprint(before) !== fingerprint(regular(file))) throw Error("TRANSFER_FILE_CHANGED");
  return { bytes: Number(before.size), sha256: checksum.digest("hex") };
};
const validateBuild = (build, commit) => {
  if (
    !commitSha(commit) ||
    build?.format !== "kosmora-linux-x64-build-v1" ||
    build.status !== "ok" ||
    build.platform !== "linux/amd64" ||
    build.commit !== commit ||
    build.image?.revision !== commit ||
    build.image?.architecture !== "amd64" ||
    build.image?.os !== "linux" ||
    !digest(build.image?.digest) ||
    !positive(build.image.bytes)
  )
    throw Error("TRANSFER_BUILD_IDENTITY_INVALID");
};

/** Record the bytes of a prepared Docker save archive. This is not a load or
 * an image attestation. The separate clean-runner load check is mandatory.
 * Keep the directory quiescent and independently retain the receipt digest. */
export async function recordTransfer(directory, commit) {
  const buildBytes = readSmall(join(directory, "build.json"));
  const build = JSON.parse(buildBytes);
  validateBuild(build, commit);
  const archive = await readArchive(join(directory, "image.tar.gz"));
  const receipt = {
    format: "kosmora.staging-image-transfer.v1",
    commit,
    platform: "linux/amd64",
    image_id: build.image.digest,
    image_bytes: build.image.bytes,
    build_sha256: hash(buildBytes),
    archive,
    deployment_authorized: false
  };
  const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + "\n");
  writeFileSync(join(directory, "transfer.json"), bytes, { flag: "wx", mode: 0o600 });
  return { receipt, receipt_sha256: hash(bytes) };
}

/** Verify an archive against a trust anchor supplied separately from it.
 * This intentionally never invokes Docker or extracts an archive. */
export async function verifyTransfer(directory, commit, expectedReceiptSha256) {
  if (!commitSha(commit) || !sha(expectedReceiptSha256)) throw Error("TRANSFER_ANCHOR_INVALID");
  const receiptBytes = readSmall(join(directory, "transfer.json"));
  if (hash(receiptBytes) !== expectedReceiptSha256) throw Error("TRANSFER_RECEIPT_MISMATCH");
  const receipt = JSON.parse(receiptBytes);
  if (
    receipt?.format !== "kosmora.staging-image-transfer.v1" ||
    receipt.commit !== commit ||
    receipt.platform !== "linux/amd64" ||
    !digest(receipt.image_id) ||
    !positive(receipt.image_bytes) ||
    !sha(receipt.build_sha256) ||
    !positive(receipt.archive?.bytes) ||
    !sha(receipt.archive?.sha256) ||
    receipt.deployment_authorized !== false
  )
    throw Error("TRANSFER_RECEIPT_INVALID");
  const buildBytes = readSmall(join(directory, "build.json"));
  if (hash(buildBytes) !== receipt.build_sha256) throw Error("TRANSFER_BUILD_MISMATCH");
  const build = JSON.parse(buildBytes);
  validateBuild(build, commit);
  if (build.image.digest !== receipt.image_id || build.image.bytes !== receipt.image_bytes)
    throw Error("TRANSFER_BUILD_MISMATCH");
  const archive = await readArchive(join(directory, "image.tar.gz"));
  if (archive.bytes !== receipt.archive.bytes || archive.sha256 !== receipt.archive.sha256)
    throw Error("TRANSFER_ARCHIVE_MISMATCH");
  if (
    !readSmall(join(directory, "transfer.json")).equals(receiptBytes) ||
    !readSmall(join(directory, "build.json")).equals(buildBytes)
  )
    throw Error("TRANSFER_FILE_CHANGED");
  return {
    commit,
    image_id: receipt.image_id,
    image_bytes: receipt.image_bytes,
    archive_bytes: archive.bytes,
    receipt_sha256: expectedReceiptSha256,
    archive_verified: true,
    image_loaded: false,
    deployment_authorized: false
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, directory, commit, anchor, ...extra] = process.argv.slice(2);
  if (extra.length || !directory || !commit) throw Error("TRANSFER_ARGUMENTS_INVALID");
  let result;
  if (action === "record" && anchor === undefined) result = await recordTransfer(directory, commit);
  else if (action === "verify" && anchor !== undefined)
    result = await verifyTransfer(directory, commit, anchor);
  else throw Error("TRANSFER_ARGUMENTS_INVALID");
  process.stdout.write(JSON.stringify(result) + "\n");
}
