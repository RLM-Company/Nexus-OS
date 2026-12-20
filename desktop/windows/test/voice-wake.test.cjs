const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { createWake, valid } = require("../voice-wake.cjs");
function fixture(timeout = 2000) {
  const signals = [],
    children = [];
  const wake = createWake({
    timeout,
    notify: (s) => signals.push(s),
    resolve: () => ({}),
    launch: () => {
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill() {
          this.killed = true;
        }
      });
      children.push(child);
      return child;
    }
  });
  return { signals, children, wake };
}
test("reject unknown paths and invalid names", () => {
  assert.equal(valid("Космора"), true);
  assert.equal(valid("Моя Луна"), true);
  for (const v of ["", null, "a", "--help", "../outside", "ко\nсмора", "а".repeat(33)])
    assert.equal(valid(v), false);
  assert.equal(createWake({ notify() {}, resolve: () => null }).start("Луна"), false);
});
test("single detector and only one event per opt in", () => {
  const { wake, signals, children } = fixture();
  assert.ok(wake.start("Космора"));
  assert.ok(!wake.start("Луна"));
  children[0].stdout.write("rea");
  children[0].stdout.write("dy\r\nclock\nwake\n");
  assert.deepEqual(signals, ["ready", "clock"]);
  assert.ok(children[0].killed);
  assert.ok(!wake.active());
});
test("reject arbitrary speech and premature command", () => {
  for (const line of ["ready\nprivate words\n", "clock\n", "a".repeat(150)]) {
    const { wake, signals, children } = fixture();
    wake.start("Луна");
    children[0].stdout.write(line);
    assert.equal(signals.at(-1), "error");
    assert.ok(!wake.active());
  }
});
test("revocation ignores old callbacks, process failure stops", () => {
  const { wake, signals, children } = fixture();
  wake.start("Луна");
  wake.stop();
  wake.start("Космора");
  children[0].stdout.write("ready\nwake\n");
  children[1].emit("exit", 1);
  assert.deepEqual(signals, ["off", "error"]);
  assert.ok(children.every((c) => c.killed));
});
test("background lease expires without restarting", async () => {
  const { wake, signals, children } = fixture(10);
  wake.start("Луна");
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(signals, ["off"]);
  assert.equal(children.length, 1);
  assert.ok(children[0].killed);
});

test("name followed by one local command is one bounded session", () => {
  const { wake, children, signals } = fixture();
  wake.start("Космора");
  children[0].stdout.write("ready\nprompt\n");
  assert.ok(wake.active());
  children[0].stdout.write("timer-300\ncancel\n");
  assert.deepEqual(signals, ["ready", "prompt", "timer-300"]);
  assert.equal(wake.active(), false);
});
test("prompt cannot extend its window or forward unapproved durations", () => {
  for (const code of ["prompt", "timer-0", "timer-301", "timer-Infinity", "draft"]) {
    const { wake, children, signals } = fixture();
    wake.start("Луна");
    children[0].stdout.write("ready\nprompt\n" + code + "\n");
    assert.deepEqual(signals, ["ready", "prompt", "error"]);
  }
});
test("timeout or manual stop after name suppresses late actions", () => {
  for (const code of ["timeout", "off"]) {
    const { wake, children, signals } = fixture();
    wake.start("Луна");
    children[0].stdout.write("ready\nprompt\n");
    if (code === "timeout") children[0].stdout.write("timeout\n");
    else wake.stop();
    children[0].stdout.write("clock\n");
    assert.deepEqual(signals, ["ready", "prompt", code]);
  }
});

test("native Python workers run from real unpacked files in the packaged app", () => {
  const { voiceDirectory } = require("../voice-wake.cjs");
  const { join } = require("node:path");
  const dir = join("Kosmora", "resources", "app.asar");
  assert.equal(voiceDirectory(dir), dir + ".unpacked");
  assert.equal(voiceDirectory(dir + ".unpacked"), dir + ".unpacked");
  assert.equal(voiceDirectory(__dirname), __dirname);
});
