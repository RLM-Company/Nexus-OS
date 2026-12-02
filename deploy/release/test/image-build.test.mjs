import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { buildImage, parseBuildArgs } from "../../../scripts/build-image.mjs";
import { verifySourceRelease } from "../verify-source.mjs";

const commit = "a".repeat(40),
  digest = "sha256:" + "b".repeat(64);
const hash = (bytes, algorithm = "sha256") => createHash(algorithm).update(bytes).digest("hex");
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "kosmora-image-test-"));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    assert.ok(basename(dir).startsWith("kosmora-image-test-"));
    rmSync(dir, { recursive: true, force: true });
  });
  const content = Buffer.from("export const ready = true;\n"),
    filePath = "app.js";
  const tree = `100644 blob ${hash(Buffer.concat([Buffer.from(`blob ${content.length}\0`), content]), "sha1")}\t${filePath}\0`;
  const manifest = {
    format: "kosmora-linux-x64-release-v1",
    commit,
    label: "test",
    source_files: 1,
    source_bytes: content.length,
    files: [{ path: filePath, bytes: content.length, sha256: hash(content) }],
    archive: {}
  };
  function write({
    bytes = content,
    name = `kosmora-${commit.slice(0, 12)}/${filePath}`,
    type = "0",
    duplicate = false,
    trailer = true,
    corrupt = false
  } = {}) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write("0000644\0", 100, 8);
    header.write(bytes.length.toString(8).padStart(11, "0") + "\0", 124, 12);
    header.fill(32, 148, 156);
    header.write(type, 156, 1);
    header.write("ustar\0", 257, 6);
    const sum = header.reduce((a, b) => a + b, 0);
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
    if (corrupt) header[0] ^= 1;
    const entry = Buffer.concat([header, bytes, Buffer.alloc((512 - (bytes.length % 512)) % 512)]);
    const tar = Buffer.concat([
      entry,
      ...(duplicate ? [entry] : []),
      ...(trailer ? [Buffer.alloc(1024)] : [])
    ]);
    const archive = gzipSync(tar);
    manifest.archive = { name: "source.tar.gz", bytes: archive.length, sha256: hash(archive) };
    manifest.source_bytes = bytes.length;
    manifest.files[0].bytes = bytes.length;
    manifest.files[0].sha256 = hash(bytes);
    writeFileSync(join(dir, "source.tar.gz"), archive);
    save();
  }
  function save() {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
  }
  const calls = [],
    contexts = [];
  function run(command, args, options) {
    calls.push([command, args]);
    if (command === "git") return args[0] === "ls-tree" ? tree : "sha1\n";
    if (command === "tar") {
      const context = args[args.indexOf("-C") + 1];
      assert.deepEqual(readdirSync(context), []);
      contexts.push(context);
      return "";
    }
    if (command === "docker" && args[0] === "version") return "fixture-daemon\n";
    if (command === "docker" && args[0] === "image")
      return `${digest} 1048576 amd64 linux ${commit}\n`;
    assert.equal(command, "docker");
    assert.equal(args[0], "build");
    assert.equal(options.cwd, contexts.at(-1));
    return "";
  }
  write();
  return {
    dir,
    manifest,
    save,
    write,
    calls,
    contexts,
    run,
    receipt: () => JSON.parse(readFileSync(join(dir, "build.json"), "utf8"))
  };
}

test("verifies every source blob, builds in a fresh context and records a pinned image", (t) => {
  const f = fixture(t);
  mkdirSync(join(f.dir, "context"));
  writeFileSync(join(f.dir, "context", "stale"), "old");
  const result = buildImage({ releaseDir: f.dir, expectedCommit: commit, run: f.run });
  assert.equal(result.status, "ok");
  assert.equal(result.image.digest, digest);
  assert.ok(result.requirements.disk_bytes > result.image.bytes);
  assert.ok(!existsSync(f.contexts[0]));
  assert.ok(existsSync(join(f.dir, "context", "stale")));
  assert.ok(!existsSync(join(f.dir, ".image-build.lock")));
});

test("rehashed transport with different content cannot impersonate the Git commit", (t) => {
  const f = fixture(t);
  f.write({ bytes: Buffer.from("changed code with its own valid manifest") });
  assert.throws(() => buildImage({ releaseDir: f.dir, run: f.run }), /RELEASE_GIT_BLOB_MISMATCH/);
  assert.equal(f.receipt().failed_stage, "verify-source");
  assert.equal(
    f.calls.some(([name]) => name === "docker" || name === "tar"),
    false
  );
});

for (const [name, options, expected] of [
  ["path traversal", { name: `kosmora-${commit.slice(0, 12)}/../outside` }, /PATH_INVALID/],
  ["symbolic link", { type: "2" }, /TYPE_INVALID/],
  ["duplicate entry", { duplicate: true }, /PATH_INVALID/],
  ["missing trailer", { trailer: false }, /SOURCE_INCOMPLETE/],
  ["bad tar checksum", { corrupt: true }, /CHECKSUM_INVALID/]
])
  test(`rejects ${name} before extraction`, (t) => {
    const f = fixture(t);
    f.write(options);
    assert.throws(() => verifySourceRelease(f.dir), expected);
  });

test("refuses an escaped archive path and an unexpected commit", (t) => {
  const f = fixture(t);
  f.manifest.archive.name = "../outside.gz";
  f.save();
  assert.throws(() => verifySourceRelease(f.dir), /MANIFEST_INVALID/);
  f.manifest.archive.name = "source.tar.gz";
  f.save();
  assert.throws(() => verifySourceRelease(f.dir, "c".repeat(40)), /MANIFEST_INVALID/);
});

test("refuses corrupt bytes even when file count is unchanged", (t) => {
  const f = fixture(t);
  writeFileSync(join(f.dir, "source.tar.gz"), "corrupt");
  assert.throws(() => buildImage({ releaseDir: f.dir, run: f.run }), /ARCHIVE_HASH_MISMATCH/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.receipt().status, "failed");
});

test("records a real command failure, cleans context, and retries with another context", (t) => {
  const f = fixture(t);
  const secret = "private command output must not enter the receipt";
  const run = (command, args, options) => {
    if (command === "docker" && args[0] === "build") throw Error(secret);
    return f.run(command, args, options);
  };
  assert.throws(() => buildImage({ releaseDir: f.dir, run }), new RegExp(secret));
  assert.equal(f.receipt().failed_stage, "docker-build");
  assert.equal(f.receipt().reason_code, "BUILD_STAGE_FAILED");
  assert.ok(!JSON.stringify(f.receipt()).includes(secret));
  assert.ok(!existsSync(f.contexts[0]));
  assert.equal(buildImage({ releaseDir: f.dir, run: f.run }).status, "ok");
  assert.notEqual(f.contexts[0], f.contexts[1]);
});

test("successful receipts and a concurrent builder lock are never overwritten", (t) => {
  const f = fixture(t);
  buildImage({ releaseDir: f.dir, run: f.run });
  const before = readFileSync(join(f.dir, "build.json")),
    count = f.calls.length;
  assert.throws(() => buildImage({ releaseDir: f.dir, run: f.run }), /BUILD_ALREADY_COMPLETE/);
  assert.deepEqual(readFileSync(join(f.dir, "build.json")), before);
  assert.equal(f.calls.length, count);
  writeFileSync(join(f.dir, ".image-build.lock"), "other builder");
  assert.throws(() => buildImage({ releaseDir: f.dir, run: f.run }), /EEXIST/);
  assert.equal(readFileSync(join(f.dir, ".image-build.lock"), "utf8"), "other builder");
  assert.deepEqual(readFileSync(join(f.dir, "build.json")), before);
});

test("invalid image identity records inspect failure instead of claiming success", (t) => {
  const f = fixture(t);
  assert.throws(
    () =>
      buildImage({
        releaseDir: f.dir,
        run(command, args, options) {
          if (command === "docker" && args[0] === "image") return `${digest} NaN amd64 linux`;
          return f.run(command, args, options);
        }
      }),
    /BUILD_IMAGE_IDENTITY_INVALID/
  );
  assert.equal(f.receipt().status, "failed");
  assert.equal(f.receipt().failed_stage, "inspect-image");
  assert.match(f.receipt().rollback_command, /deploy\/release\/deploy-release.sh/);
});

test("malformed CLI flags cannot silently disable an expected failure drill", () => {
  for (const args of [
    ["--release", "/release", "--fail-at"],
    ["--release", "/release", "--dry-run"],
    ["--release", "/one", "--release", "/two"],
    ["--release", "--expected-commit", commit]
  ])
    assert.throws(() => parseBuildArgs(args), /BUILD_ARGUMENTS_INVALID/);
  assert.deepEqual(parseBuildArgs(["--release", "/release", "--expected-commit", commit]), {
    releaseDir: "/release",
    expectedCommit: commit
  });
});

test("another image revision cannot be recorded as this release", (t) => {
  const f = fixture(t);
  assert.throws(
    () =>
      buildImage({
        releaseDir: f.dir,
        run(command, args, options) {
          if (command === "docker" && args[0] === "image")
            return `${digest} 1048576 amd64 linux ${"c".repeat(40)}`;
          return f.run(command, args, options);
        }
      }),
    /BUILD_IMAGE_IDENTITY_INVALID/
  );
  assert.equal(f.receipt().image, null);
  assert.equal(f.receipt().failed_stage, "inspect-image");
});
