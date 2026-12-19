const { test } = require("node:test");
const assert = require("node:assert/strict");
const { PassThrough } = require("node:stream");
const { EventEmitter } = require("node:events");
const { createDialog } = require("../voice-dialog.cjs");
function setup(t, timeout = 5000) {
  const events = [],
    workers = [];
  const dialog = createDialog({
    timeout,
    notify: (event) => events.push(event),
    resolve: () => ({ helper: "voice-wake.py" }),
    launch: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill() {
          this.killed = true;
        }
      });
      workers.push(child);
      return child;
    }
  });
  t.after(() => dialog.close());
  assert.equal(dialog.start(), true);
  assert.equal(dialog.mode("listen"), false);
  const send = (turn, kind, text = "") =>
    workers.at(-1).stdout.write(JSON.stringify([turn, kind, text]) + "\n");
  send(0, "ready");
  return { dialog, events, workers, send };
}
test("one worker and only one response per turn across interruptions", (t) => {
  const { dialog, events, workers, send } = setup(t);
  assert.equal(dialog.start(), false);
  assert.equal(dialog.mode("other"), false);
  dialog.mode("listen");
  dialog.mode("listen");
  const line = Buffer.from('[1,"text","луна"]\n');
  workers[0].stdout.write(line.subarray(0, 12));
  workers[0].stdout.write(line.subarray(12));
  send(1, "text", "duplicate");
  dialog.mode("interrupt");
  send(2, "interrupt");
  dialog.mode("listen");
  send(3, "text", "продолжай");
  assert.deepEqual(events, [
    { kind: "ready" },
    { kind: "text", text: "луна" },
    { kind: "interrupt" },
    { kind: "text", text: "продолжай" }
  ]);
  assert.equal(workers.length, 1);
});
test("mute and teardown suppress old transcripts even after resume", (t) => {
  const { dialog, events, workers, send } = setup(t);
  dialog.mode("listen");
  dialog.mode("pause");
  send(1, "text", "late");
  dialog.mode("listen");
  send(1, "text", "late");
  dialog.close();
  send(3, "text", "later");
  assert.ok(workers[0].killed);
  dialog.start();
  workers[0].emit("exit", 1);
  send(0, "ready");
  assert.deepEqual(
    events.map((e) => e.kind),
    ["ready", "off", "ready"]
  );
});
test("playback mode never forwards speech", (t) => {
  const { dialog, events, send } = setup(t);
  dialog.mode("interrupt");
  send(1, "text", "echo");
  assert.deepEqual(events, [{ kind: "ready" }, { kind: "error" }]);
  assert.ok(!dialog.active());
});
test("reject malformed messages and never replay failed actions", (t) => {
  for (const invalid of [
    "not json",
    "{}",
    JSON.stringify([2, "text", "future"]),
    JSON.stringify([1, "text", "x".repeat(2001)]),
    "x".repeat(8193)
  ]) {
    const { dialog, events, workers } = setup(t);
    dialog.mode("listen");
    workers[0].stdout.write(invalid + "\n");
    assert.ok(!dialog.active());
    assert.equal(events.at(-1).kind, "error");
    assert.equal(workers.length, 1);
  }
});
test("worker loss closes the microphone lease", (t) => {
  const { dialog, events, workers } = setup(t);
  dialog.mode("listen");
  workers[0].emit("exit", 1);
  assert.ok(!dialog.active());
  assert.equal(events.at(-1).kind, "error");
});
test("session expires without rearming", async (t) => {
  const { dialog, events, workers } = setup(t, 10);
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(!dialog.active());
  assert.equal(events.at(-1).kind, "timeout");
  assert.equal(workers.length, 1);
});
