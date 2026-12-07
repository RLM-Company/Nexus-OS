"use strict";
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const { test } = require("node:test");

const script = join(__dirname, "..", "..", "..", "scripts", "check-forma-repository.cjs");
const root = process.env.KOSMORA_FORMA_RUNTIME_ROOT;
const source = 'body = box(2, 1, 1) | bevel("all", 0.1)';
const run = (input, env = {}) =>
  spawnSync(process.execPath, [script], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: 30000
  });

test("check adapter refuses a snapshot without .forma sources", () => {
  const result = run({ files: [{ path: "index.js", content: "console.log(1)" }] });
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /NO_FORMASOURCE_CHECK_FILES|FORMA_CHECK_UNSAFE_PATH|FORMA_CHECK_MIXED_EXECUTABLES/
  );
});

test("check adapter rejects unsafe paths and duplicate sources before any build", () => {
  for (const path of ["../model.forma", "/model.forma", "C:\\model.forma", "a/../model.forma"]) {
    const result = run({ files: [{ path, content: source }] });
    assert.equal(result.status, 1, path);
    assert.match(result.stderr, /FORMA_CHECK_UNSAFE_PATH/);
  }
  const duplicate = run({
    files: [
      { path: "a.forma", content: source },
      { path: "A.forma", content: source }
    ]
  });
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /FORMA_CHECK_DUPLICATE_PATH/);
});

test("check adapter refuses source with external import before building", () => {
  const result = run({ files: [{ path: "model.forma", content: 'body = load("secret")' }] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FORMA_(CHECK_|EXTERNAL_|SOURCE_)/);
});

test("missing or altered runtime is an honest refusal, never a green result", () => {
  const result = run(
    { files: [{ path: "model.forma", content: source }] },
    { KOSMORA_FORMA_RUNTIME_ROOT: "" }
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /FORMA_NOT_INSTALLED/);
});

test(
  "real WASM build produces a bound geometry receipt when the runtime is installed",
  { skip: !root },
  () => {
    const result = run({
      files: [{ path: "model.forma", content: source }],
      commit_binding: "main:90adb284"
    });
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(lines.length, 1);
    const [receipt] = lines;
    assert.equal(receipt.format, "kosmora.forma.check-receipt.v1");
    assert.equal(receipt.tool.version, "0.4.5");
    assert.match(receipt.tool.integrity, /^sha512-/);
    assert.equal(receipt.source.path, "model.forma");
    assert.match(receipt.source.sha256, /^[a-f0-9]{64}$/);
    assert.equal(receipt.geometry.format, "kosmora.forma.geometry.v1");
    assert.deepEqual(receipt.geometry.bounds.size, [2, 1, 1]);
    assert.ok(receipt.geometry.triangles > 0);
    assert.equal(receipt.result, "pass");
    assert.equal(receipt.commit_binding, "main:90adb284");
    // The same source with a different binding is a different receipt.
    const other = run({
      files: [{ path: "model.forma", content: source }],
      commit_binding: "main:other"
    });
    assert.equal(other.status, 0, other.stderr);
    assert.equal(JSON.parse(other.stdout.trim()).commit_binding, "main:other");
    // A different source hash makes the previous receipt inapplicable.
    const changed = run({
      files: [{ path: "model.forma", content: "body = box(3, 1, 1)" }]
    });
    assert.equal(changed.status, 0, changed.stderr);
    assert.notEqual(JSON.parse(changed.stdout.trim()).source.sha256, receipt.source.sha256);
  }
);
