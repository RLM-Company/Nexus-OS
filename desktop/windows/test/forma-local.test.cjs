"use strict";
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { fork } = require("node:child_process");
const { EventEmitter } = require("node:events");
const {
  validateSource,
  verifyRuntime,
  verifyFiles,
  executeModel,
  createModelHistory,
  installRuntime,
  hash
} = require("../forma-local.cjs");
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "kosmora-forma-tests-"));
after(() => {
  assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
  assert.match(path.basename(directory), /^kosmora-forma-tests-/);
  fs.rmSync(directory, { recursive: true, force: true });
});
const root = process.env.KOSMORA_FORMA_RUNTIME_ROOT;
const source = 'body = box(2, 1, 1) | bevel("all", 0.1)';
const spawnWorker = (worker) =>
  fork(worker, [], { stdio: ["ignore", "ignore", "ignore", "ipc"], env: {} });
test("source cannot select host files or inject a shell command", () => {
  for (const value of [
    null,
    {},
    " ",
    "x".repeat(32001),
    'load("C:/private.obj")',
    'include("other.forma")'
  ])
    assert.throws(() => validateSource(value));
  assert.equal(validateSource(source), source);
});
test("missing runtime and pre-cancelled tasks never start a process", async () => {
  let calls = 0;
  const spawn = () => {
    calls++;
    throw Error("unexpected");
  };
  await assert.rejects(
    executeModel({ root: directory, source, spawnWorker: spawn }),
    /NOT_INSTALLED/
  );
  await assert.rejects(
    executeModel({ root: directory, source, spawnWorker: spawn, signal: AbortSignal.abort() }),
    /CANCELLED/
  );
  assert.equal(calls, 0);
});
test("installer rejects altered upstream bytes before writing runtime files", async () => {
  await assert.rejects(
    installRuntime(
      path.join(directory, "bad-install"),
      async () => new Response("changed tarball")
    ),
    /DOWNLOAD_CHANGED/
  );
  assert.equal(fs.existsSync(path.join(directory, "bad-install")), false);
});
test("results require matching bytes, digests, formats and bounded output", () => {
  assert.throws(() => verifyFiles([]), /BAD_RESULT/);
  assert.throws(
    () => verifyFiles([{ bytes: 9000000 }, { bytes: 1 }, { bytes: 1 }]),
    /OUTPUT_TOO_LARGE/
  );
  const files = ["glb", "obj", "png"].map((format) => ({
    name: "model." + format,
    bytes: 1,
    data: "YQ==",
    sha256: hash("b")
  }));
  assert.throws(() => verifyFiles(files), /BAD_RESULT/);
});
test(
  "real Forma creates independent GLB, OBJ and PNG; the input and history survive failed edits",
  { skip: !root },
  async () => {
    assert.equal(verifyRuntime(root), true);
    const result = await executeModel({ root, source, spawnWorker });
    assert.equal(result.source_sha256, hash(source));
    assert.equal(result.engine, "forma-3d@0.4.5");
    verifyFiles(result.files);
    const glb = Buffer.from(result.files.find((f) => f.name === "model.glb").data, "base64");
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
    assert.equal(json.asset.version, "2.0");
    assert.ok(json.meshes.length > 0);
    assert.ok(json.accessors.some((a) => a.count > 0));
    const png = Buffer.from(result.files.find((f) => f.name === "model.png").data, "base64");
    assert.equal(png.readUInt32BE(16), 512);
    assert.equal(png.readUInt32BE(20), 512);
    const history = createModelHistory({
      directory: path.join(directory, "history"),
      seal: (text) => Buffer.from(text).toString("base64"),
      open: (text) => Buffer.from(text, "base64").toString()
    });
    const saved = history.save("owner-a@origin-a", "project-one", source, result);
    assert.equal(history.save("owner-a@origin-a", "project-one", source, result).id, saved.id);
    assert.deepEqual(history.list("owner-b@origin-a", "project-one"), []);
    assert.deepEqual(history.list("owner-a@origin-a", "project-two"), []);
    assert.deepEqual(history.list("owner-a@origin-b", "project-one"), []);
    await assert.rejects(executeModel({ root, source: "invalid shape !!!", spawnWorker }));
    assert.equal(
      history.list("owner-a@origin-a", "project-one")[0].files[0].sha256,
      saved.files[0].sha256
    );
    const revisionSource = 'body = box(3, 1, 1) | bevel("all", 0.1)';
    const revision = await executeModel({ root, source: revisionSource, spawnWorker });
    assert.notEqual(revision.files[0].sha256, saved.files[0].sha256);
    history.save("owner-a@origin-a", "project-one", revisionSource, revision);
    assert.equal(history.list("owner-a@origin-a", "project-one").length, 2);
    history.clearAll();
    assert.deepEqual(history.list("owner-a@origin-a", "project-one"), []);
  }
);
test(
  "a timed-out or cancelled worker is killed and cannot publish late output",
  { skip: !root },
  async () => {
    let killed = 0;
    let child;
    const spawn = () => {
      child = new EventEmitter();
      child.postMessage = () => {};
      child.kill = () => {
        killed++;
      };
      return child;
    };
    await assert.rejects(
      executeModel({ root, source, spawnWorker: spawn, timeoutMs: 5 }),
      /TIMEOUT/
    );
    assert.equal(killed, 1);
    child.emit("message", { ok: true, files: [] });
    assert.equal(killed, 1);
    const controller = new AbortController();
    const task = executeModel({ root, source, spawnWorker: spawn, signal: controller.signal });
    controller.abort();
    await assert.rejects(task, /CANCELLED/);
    assert.equal(killed, 2);
  }
);
