"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createComputerApiClient } = require("../computer-api-client.cjs");
const { createComputerSessionRecovery } = require("../computer-session-recovery.cjs");

// DPAPI is provided by Electron in the app. A real authenticated cipher lets
// the two test processes share a disposable profile without persisting plaintext.
function fixtureCodec(key) {
  const { randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");
  return {
    seal(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const bytes = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64");
    },
    open(value) {
      const bytes = Buffer.from(value, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString(
        "utf8"
      );
    }
  };
}

test("a killed executor revokes its exact old grant before opening a fresh session", async (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "kosmora-session-recovery-"));
  const key = randomBytes(32);
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const events = [];
  let active;
  let refuseDelete = false;
  const server = http.createServer(async (req, res) => {
    const parts = req.url.split("/");
    const project = parts[4];
    const id = parts[6];
    res.setHeader("content-type", "application/json");
    if (req.method === "DELETE") {
      events.push({ method: "DELETE", project, id });
      if (refuseDelete) {
        res.statusCode = 503;
        return res.end(JSON.stringify({ error: { code: "COMPUTER_RUNTIME_UNAVAILABLE" } }));
      }
      if (id !== active?.id || req.headers["x-kosmora-computer-token"] !== active.token) {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: { code: "COMPUTER_SESSION_NOT_FOUND" } }));
      }
      active = null;
      return res.end(JSON.stringify({ stopped: true }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    events.push({ method: "POST", project, id: input.client_request_id });
    if (active) {
      res.statusCode = 409;
      return res.end(JSON.stringify({ error: { code: "COMPUTER_BUSY" } }));
    }
    active = { id: input.client_request_id, token: input.client_secret };
    res.end(
      JSON.stringify({ id: active.id, planner: { kind: "model_gateway", mode: "provider" } })
    );
  });
  server.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const owner = { owner: "test-owner", origin: "http://127.0.0.1:" + server.address().port };
  const recover = () => createComputerSessionRecovery(profile, { codec: fixtureCodec(key) });
  const worker = spawn(
    process.execPath,
    [
      "-e",
      `
    const { createComputerSessionRecovery } = require("./computer-session-recovery.cjs");
    const { createComputerApiClient } = require("./computer-api-client.cjs");
    const context = JSON.parse(process.env.DEVICE_RECOVERY_TEST_CONTEXT);
    const codec = (${fixtureCodec.toString()})(Buffer.from(process.env.DEVICE_RECOVERY_TEST_KEY, "hex"));
    const recovery = createComputerSessionRecovery(process.env.DEVICE_RECOVERY_TEST_PROFILE, { codec });
    const client = createComputerApiClient({ identity: async () => context, getSession: () => ({ fetch }), recovery });
    client.begin({ context, project: "first", goal: "inspect", maxSteps: 3 }).then((s) => {
      process.send(s.id);
      setInterval(() => {}, 1000);
    }).catch(() => { process.exitCode = 1; });
  `
    ],
    {
      cwd: path.join(__dirname, ".."),
      env: {
        ...process.env,
        DEVICE_RECOVERY_TEST_PROFILE: profile,
        DEVICE_RECOVERY_TEST_CONTEXT: JSON.stringify(owner),
        DEVICE_RECOVERY_TEST_KEY: key.toString("hex")
      },
      stdio: ["ignore", "ignore", "inherit", "ipc"]
    }
  );
  t.after(() => {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
  });
  const [firstId] = await Promise.race([
    once(worker, "message"),
    once(worker, "exit").then(() => {
      throw Error("first executor exited before acceptance");
    })
  ]);
  assert.equal(firstId, active.id);
  const oldToken = active.token;
  const closed = once(worker, "close");
  worker.kill("SIGKILL");
  await closed;

  const recovery = recover();
  assert.equal(recovery.read({ ...owner, owner: "other-owner" }), null);
  assert.equal(recovery.read({ ...owner, origin: "https://other.invalid" }), null);
  const newClient = createComputerApiClient({
    identity: async () => owner,
    getSession: () => ({ fetch }),
    recovery
  });
  const next = { context: owner, goal: "check previous result", project: "second", maxSteps: 3 };
  refuseDelete = true;
  await assert.rejects(newClient.begin(next), /COMPUTER_SESSION_RECOVERY_UNAVAILABLE/);
  assert.equal(active.id, firstId);
  const directory = path.join(profile, "computer-session-recovery-v1");
  const ciphertext = fs.readFileSync(path.join(directory, fs.readdirSync(directory)[0]), "utf8");
  assert.doesNotMatch(ciphertext, new RegExp(firstId + "|" + oldToken));
  assert.deepEqual(
    events.map((e) => e.method),
    ["POST", "DELETE"]
  );
  refuseDelete = false;
  const fresh = await newClient.begin(next);
  assert.notEqual(fresh.id, firstId);
  assert.deepEqual(events, [
    { method: "POST", project: "first", id: firstId },
    { method: "DELETE", project: "first", id: firstId },
    { method: "DELETE", project: "first", id: firstId },
    { method: "POST", project: "second", id: fresh.id }
  ]);
  await newClient.end({ session: fresh, project: next.project });
  assert.equal(recover().read(owner), null);
  assert.equal(active, null);
});
