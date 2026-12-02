import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";

const MAX_SOURCE = 64 * 1024 * 1024;
const MAX_ARCHIVE = 80 * 1024 * 1024;
const MAX_FILES = 20_000;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const refuse = (code) => {
  throw new Error(code);
};
const natural = (n) => Number.isSafeInteger(n) && n >= 0;
const safePath = (name) =>
  typeof name === "string" &&
  name.length > 0 &&
  !/[\\:\x00-\x1f\x7f]/u.test(name) &&
  !name.startsWith("/") &&
  !name.split("/").some((part) => !part || part === "." || part === "..") &&
  !name.split("/").some((part) => part === "node_modules" || part === ".git") &&
  !/(?:^|\/)\.env(?:$|\.(?!example$))/u.test(name) &&
  !/\.(?:pem|key|db|db-wal|db-shm|sqlite|sqlite3)$/iu.test(name) &&
  !/^(?:qa|\.tmp)\//u.test(name);

function regularFile(directory, name, maximum) {
  const file = join(directory, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximum)
    refuse("RELEASE_FILE_INVALID");
  return readFileSync(file);
}
const field = (block, start, size) => {
  const value = block.subarray(start, start + size);
  const end = value.indexOf(0);
  return new TextDecoder("utf-8", { fatal: true }).decode(end < 0 ? value : value.subarray(0, end));
};
function octal(block, start, size) {
  const value = field(block, start, size).trim();
  if (!/^[0-7]+$/u.test(value)) refuse("RELEASE_TAR_NUMBER_INVALID");
  const number = Number.parseInt(value, 8);
  if (!natural(number)) refuse("RELEASE_TAR_NUMBER_INVALID");
  return number;
}

/** Checks transport integrity and every regular USTAR entry before extraction.
 * This is not a signature: the builder must additionally compare blobs with Git.
 */
export function verifySourceRelease(directory, expectedCommit) {
  directory = realpathSync(resolve(directory));
  const manifest = JSON.parse(regularFile(directory, "manifest.json", 8 * 1024 * 1024));
  if (
    manifest.format !== "kosmora-linux-x64-release-v1" ||
    !/^[a-f0-9]{40}$/u.test(manifest.commit ?? "") ||
    !/^[a-z0-9][a-z0-9._-]{0,63}$/u.test(manifest.label ?? "") ||
    (expectedCommit !== undefined && manifest.commit !== expectedCommit) ||
    manifest.archive?.name !== "source.tar.gz" ||
    !natural(manifest.archive?.bytes) ||
    manifest.archive.bytes > MAX_ARCHIVE ||
    !/^[a-f0-9]{64}$/u.test(manifest.archive?.sha256 ?? "") ||
    !natural(manifest.source_bytes) ||
    manifest.source_bytes > MAX_SOURCE ||
    !Number.isSafeInteger(manifest.source_files) ||
    manifest.source_files < 1 ||
    manifest.source_files > MAX_FILES ||
    !Array.isArray(manifest.files) ||
    manifest.files.length !== manifest.source_files
  )
    refuse("RELEASE_MANIFEST_INVALID");
  const declared = new Map();
  for (const file of manifest.files) {
    if (
      !safePath(file.path) ||
      declared.has(file.path) ||
      !natural(file.bytes) ||
      file.bytes > MAX_SOURCE ||
      !/^[a-f0-9]{64}$/u.test(file.sha256 ?? "")
    )
      refuse("RELEASE_MANIFEST_FILE_INVALID");
    declared.set(file.path, file);
  }
  if (manifest.files.reduce((sum, file) => sum + file.bytes, 0) !== manifest.source_bytes)
    refuse("RELEASE_SOURCE_SIZE_MISMATCH");
  const archive = regularFile(directory, "source.tar.gz", MAX_ARCHIVE);
  if (archive.length !== manifest.archive.bytes || hash(archive) !== manifest.archive.sha256)
    refuse("RELEASE_ARCHIVE_HASH_MISMATCH");
  const tar = gunzipSync(archive, {
    maxOutputLength: MAX_SOURCE + MAX_FILES * 1024 + 1024
  });
  if (tar.length % 512 !== 0) refuse("RELEASE_TAR_TRUNCATED");
  const prefix = `kosmora-${manifest.commit.slice(0, 12)}/`;
  const files = [];
  const seen = new Set();
  let trailer = false;
  let at = 0;
  let total = 0;
  while (at < tar.length) {
    const block = tar.subarray(at, at + 512);
    if (block.every((value) => value === 0)) {
      if (tar.length - at < 1024 || !tar.subarray(at).every((value) => value === 0))
        refuse("RELEASE_TAR_TRAILER_INVALID");
      at = tar.length;
      trailer = true;
      break;
    }
    const checksum = octal(block, 148, 8);
    let calculated = 0;
    for (let i = 0; i < 512; i++) calculated += i >= 148 && i < 156 ? 32 : block[i];
    if (checksum !== calculated) refuse("RELEASE_TAR_CHECKSUM_INVALID");
    if (field(block, 257, 6) !== "ustar" || block[156] !== 48) refuse("RELEASE_TAR_TYPE_INVALID");
    const name = field(block, 0, 100);
    const parent = field(block, 345, 155);
    const full = parent ? `${parent}/${name}` : name;
    if (!full.startsWith(prefix)) refuse("RELEASE_TAR_PATH_INVALID");
    const filePath = full.slice(prefix.length);
    if (!safePath(filePath) || seen.has(filePath)) refuse("RELEASE_TAR_PATH_INVALID");
    const size = octal(block, 124, 12);
    const mode = octal(block, 100, 8);
    if (![0o644, 0o755].includes(mode) || size > MAX_SOURCE - total)
      refuse("RELEASE_TAR_FILE_INVALID");
    const start = at + 512;
    const next = start + Math.ceil(size / 512) * 512;
    if (next > tar.length || !tar.subarray(start + size, next).every((value) => value === 0))
      refuse("RELEASE_TAR_TRUNCATED");
    const bytes = tar.subarray(start, start + size);
    const entry = declared.get(filePath);
    if (!entry || entry.bytes !== size || entry.sha256 !== hash(bytes))
      refuse("RELEASE_SOURCE_FILE_MISMATCH");
    files.push({ path: filePath, mode, bytes });
    seen.add(filePath);
    if (files.length > manifest.source_files) refuse("RELEASE_SOURCE_FILE_MISMATCH");
    total += size;
    at = next;
  }
  // Every valid archive ends with at least two zero blocks.
  if (
    !trailer ||
    tar.length < 1024 ||
    !tar.subarray(tar.length - 1024).every((value) => value === 0) ||
    files.length !== manifest.source_files ||
    total !== manifest.source_bytes
  )
    refuse("RELEASE_SOURCE_INCOMPLETE");
  return { manifest, files, archivePath: join(directory, "source.tar.gz") };
}

export function verifyGitSource(files, tree, algorithm = "sha1") {
  if (!["sha1", "sha256"].includes(algorithm)) refuse("RELEASE_GIT_FORMAT_INVALID");
  const entries = tree.split("\0").filter(Boolean);
  if (entries.length !== files.length) refuse("RELEASE_GIT_TREE_MISMATCH");
  const actual = new Map(files.map((file) => [file.path, file]));
  for (const entry of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/u.exec(entry);
    const file = match && actual.get(match[3]);
    if (!file || file.mode !== (Number.parseInt(match[1], 8) & 0o777))
      refuse("RELEASE_GIT_TREE_MISMATCH");
    const digest = createHash(algorithm)
      .update(`blob ${file.bytes.length}\0`)
      .update(file.bytes)
      .digest("hex");
    if (digest !== match[2]) refuse("RELEASE_GIT_BLOB_MISMATCH");
    actual.delete(file.path);
  }
  if (actual.size) refuse("RELEASE_GIT_TREE_MISMATCH");
}
