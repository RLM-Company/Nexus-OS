"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { test } = require("node:test");
const { once } = require("node:events");
const { join } = require("node:path");
const root = process.env.KOSMORA_FORMA_RUNTIME_ROOT;
const source = 'body = box(2, 1, 1) | bevel("all", 0.1)';
const token = "oc5-forma-executor-test-token-1234567890";

function digest(files) {
  const { createHash } = require("node:crypto");
  const hash = createHash("sha256").update("kosmora-code-agent-snapshot-v1\0");
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const p = Buffer.from(file.path, "utf8");
    const c = Buffer.from(file.content, "utf8");
    hash
      .update(p.length + ":")
      .update(p)
      .update(c.length + ":")
      .update(c);
  }
  return hash.digest("hex");
}

async function startServer() {
  const child = spawn(
    process.execPath,
    [join(__dirname, "..", "..", "..", "scripts", "forma-executor-server.cjs"), "0"],
    {
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      env: { ...process.env, FORMA_EXECUTOR_TOKEN: token }
    }
  );
  const line = await new Promise((resolve, reject) => {
    child.stdout.once("data", (chunk) => resolve(chunk.toString("utf8").trim()));
    child.once("error", reject);
  });
  return { child, base: "http://127.0.0.1:" + JSON.parse(line).port + "/v1/jobs" };
}

const request = async (url, method, body) => {
  const response = await fetch(url, {
    method,
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: response.status, body: await response.json() };
};

test("HTTP Forma executor returns a real geometry-backed result", { skip: !root }, async () => {
  const server = await startServer();
  try {
    const id = "11111111-1111-4111-8111-111111111111";
    const files = [
      { path: "z.forma", content: source },
      { path: "a.forma", content: source },
      { path: "README.md", content: "# Model package" }
    ];
    const expectedDigest = digest(files);
    const unauthorized = await fetch(server.base + "/" + id, {
      method: "PUT",
      headers: { authorization: "Bearer wrong" },
      body: "{}"
    });
    assert.equal(unauthorized.status, 401);
    const put = await request(server.base + "/" + id, "PUT", {
      check: "forma",
      expectedDigest,
      files
    });
    assert.equal(put.status, 202, JSON.stringify(put.body));
    let result;
    for (let i = 0; i < 60; i++) {
      const poll = await request(server.base + "/" + id, "GET");
      if (poll.status === 200) {
        result = poll.body;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(result, "job never completed");
    assert.equal(result.status, "passed", JSON.stringify(result.stderr));
    assert.equal(result.snapshotDigest, expectedDigest);
    assert.match(result.stdout, /kosmora\.forma\.check-receipt\.v1/);
    assert.match(result.stdout, /"triangles":/);
    const replay = await request(server.base + "/" + id, "PUT", {
      check: "forma",
      expectedDigest,
      files
    });
    assert.equal(replay.status, 200);
    const stale = await request(server.base + "/" + id, "PUT", {
      check: "forma",
      expectedDigest: digest([{ path: "model.forma", content: "body = box(3, 1, 1)" }]),
      files: [{ path: "model.forma", content: "body = box(3, 1, 1)" }]
    });
    assert.equal(stale.status, 409);

    // A cancelled job cannot publish a late receipt, and a new job id is
    // required for the same source (no silent reuse of the cancelled result).
    const cancelId = "22222222-2222-4222-8222-222222222222";
    const started = await request(server.base + "/" + cancelId, "PUT", {
      check: "forma",
      expectedDigest,
      files
    });
    assert.equal(started.status, 202);
    const cancelled = await request(server.base + "/" + cancelId, "DELETE");
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.cleanupVerified, true);
    assert.equal(cancelled.body.snapshotDigest, expectedDigest);
    assert.notEqual(cancelled.body.status, "passed");
    await new Promise((r) => setTimeout(r, 500));
    const afterCancel = await request(server.base + "/" + cancelId, "GET");
    assert.notEqual(afterCancel.body.status, "passed");
  } finally {
    server.child.kill("SIGTERM");
    await once(server.child, "exit");
  }
});

test("Forma checker ends after abrupt executor loss", { skip: !root, timeout: 15000 }, async () => {
  const server = await startServer();
  const started = once(server.child, "message");
  const files = [{ path: "модели/корпус.forma", content: source }];
  try {
    const result = await request(server.base + "/33333333-3333-4333-8333-333333333333", "PUT", {
      check: "forma",
      expectedDigest: digest(files),
      files
    });
    assert.equal(result.status, 202);
    const [diagnostic] = await started;
    assert.equal(diagnostic.event, "forma-checker-started");
    process.kill(diagnostic.pid, 0);
    const exited = once(server.child, "exit");
    server.child.kill("SIGKILL");
    await exited;
    let alive = true;
    for (let attempt = 0; attempt < 60 && alive; attempt++) {
      try {
        process.kill(diagnostic.pid, 0);
      } catch (error) {
        if (error.code !== "ESRCH") throw error;
        alive = false;
      }
      if (alive) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(alive, false, "checker/WASM execution survived its owning executor");
  } finally {
    if (server.child.exitCode === null && server.child.signalCode === null)
      server.child.kill("SIGKILL");
  }
});

test("Forma preserves Unicode split across HTTP body chunks", { skip: !root }, async () => {
  const server = await startServer();
  try {
    const files = [{ path: "модели/корпус.forma", content: source }];
    const body = Buffer.from(
      JSON.stringify({ files, check: "forma", expectedDigest: digest(files) })
    );
    const cut = body.indexOf(Buffer.from("м")) + 1;
    const response = await new Promise((resolve, reject) => {
      const req = require("node:http").request(
        server.base + "/44444444-4444-4444-8444-444444444444",
        {
          method: "PUT",
          headers: { authorization: "Bearer " + token, "content-type": "application/json" }
        },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () =>
            resolve({ code: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) })
          );
        }
      );
      req.once("error", reject);
      req.write(body.subarray(0, cut));
      setTimeout(() => req.end(body.subarray(cut)), 20);
    });
    assert.equal(response.code, 202);
    let final;
    for (let attempt = 0; attempt < 60; attempt++) {
      const value = await request(server.base + "/44444444-4444-4444-8444-444444444444", "GET");
      if (value.status === 200) {
        final = value.body;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(final?.status, "passed", final?.stderr);
    assert.equal(JSON.parse(final.stdout).source.path, files[0].path);
    assert.equal(final.cleanupVerified, true);
  } finally {
    const exited = once(server.child, "exit");
    server.child.kill("SIGTERM");
    await exited;
  }
});
