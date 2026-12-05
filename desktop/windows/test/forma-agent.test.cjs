"use strict";
const { test, after } = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  { fork } = require("node:child_process");
const { runFormaAgent, parseDecision } = require("../forma-agent.cjs");
const { executeModel, createModelHistory } = require("../forma-local.cjs");
const { inspectGeometry } = require("../forma-geometry.cjs");
const { createFormaJournal } = require("../forma-journal.cjs");
const root = process.env.KOSMORA_FORMA_RUNTIME_ROOT;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "kosmora-forma-agent-"));
after(() => {
  assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir()));
  assert.match(path.basename(temp), /^kosmora-forma-agent-/);
  fs.rmSync(temp, { recursive: true, force: true });
});
const codec = {
  seal: (text) => Buffer.from(text).toString("base64"),
  open: (text) => Buffer.from(text, "base64").toString()
};

test(
  "millimetre source exports matching metre/Y-up OBJ and GLB geometry",
  { skip: !root },
  async () => {
    const result = await executeModel({
      root,
      source: 'units("mm")\nbody = box(1000,500,200)',
      spawnWorker: (worker) =>
        fork(worker, [], { stdio: ["ignore", "ignore", "ignore", "ipc"], env: {} })
    });
    const expected = [1, 0.2, 0.5];
    result.analysis.bounds.size.forEach((value, i) =>
      assert.ok(Math.abs(value - expected[i]) < 0.000001)
    );
    const glb = Buffer.from(result.files.find((f) => f.name === "model.glb").data, "base64");
    const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString());
    const position = json.accessors.find((a) => a.type === "VEC3" && a.min && a.max);
    position.max
      .map((value, i) => value - position.min[i])
      .forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 0.000001));
    assert.equal(result.analysis.coordinate_system, "Y_UP_METRES_V1");
  }
);
function fixture(name, decisions) {
  const history = createModelHistory({ directory: path.join(temp, name, "models"), ...codec });
  const journal = createFormaJournal({ directory: path.join(temp, name, "tasks"), ...codec });
  const namespace = "owner-a@origin",
    scope = "project-a",
    controller = new AbortController();
  let calls = 0;
  const client = {
    supportsVision: async () => false,
    turn: async (state, save) => {
      calls++;
      state.chat_id = "test-chat";
      state.pending.run_id = "run-" + calls;
      state.pending.response = JSON.stringify(decisions.shift());
      save();
      return state.pending.response;
    }
  };
  const build = async (source) => {
    const result = await executeModel({
      root,
      source,
      spawnWorker: (worker) =>
        fork(worker, [], { stdio: ["ignore", "ignore", "ignore", "ipc"], env: {} })
    });
    return {
      ...history.save(namespace, scope, source, result),
      analysis: result.analysis,
      spec: result.spec
    };
  };
  const input = {
    id: "12345678-0000-4000-8000-123456789012",
    goal: "Ящик 2 × 1 × 1 м",
    source: "body = box(1,1,1)",
    dimensions: [2, 1, 1],
    client,
    journal,
    history,
    namespace,
    scope,
    build,
    signal: controller.signal,
    current: () => true
  };
  return { input, history, journal, controller, calls: () => calls };
}
test("agent accepts only a bounded build/accept protocol", () => {
  assert.throws(() => parseDecision('{"action":"shell","source":"anything","summary":"x"}'));
  assert.throws(() =>
    parseDecision('{"action":"build","source":"load(\"private.obj\")","summary":"x"}')
  );
  assert.equal(parseDecision("```forma\nbody = box(1,1,1)\n```").action, "build");
});
test("geometry inspection refuses NaN, missing faces and invalid indices", () => {
  const inspect = (text) =>
    inspectGeometry([{ name: "model.obj", data: Buffer.from(text).toString("base64") }]);
  assert.throws(() => inspect("v NaN 0 0\nf 1 1 1"), /NONFINITE/);
  assert.throws(() => inspect("v 0 0 0"), /EMPTY/);
  assert.throws(() => inspect("v 0 0 0\nf 1 2 3"), /BAD_OBJ/);
});

test("touching separate OBJ objects cannot hide each other's open edges", () => {
  const obj = "v 0 0 0\nv 1 0 0\nv 0 1 0\no first\nf 1 2 3\no second\nf 1 3 2";
  const analysis = inspectGeometry([
    { name: "model.obj", data: Buffer.from(obj).toString("base64") }
  ]);
  assert.equal(analysis.objects, 2);
  assert.equal(analysis.boundary_edges, 6);
  assert.deepEqual(analysis.warnings, ["OPEN_EDGES"]);
});

test(
  "accepted geometry resumes finalization without another model request",
  { skip: !root },
  async () => {
    const f = fixture("finalize", [
      { action: "build", source: "body = box(2,1,1)", summary: "Правильный размер" },
      { action: "accept", summary: "Проверено по исходнику и размерам." }
    ]);
    const annotate = f.history.annotate.bind(f.history);
    let interrupted = false;
    f.history.annotate = (...args) => {
      if (!interrupted) {
        interrupted = true;
        throw Error("SIMULATED_DISK_INTERRUPTION");
      }
      return annotate(...args);
    };
    await assert.rejects(runFormaAgent(f.input), /DISK_INTERRUPTION/);
    assert.equal(f.journal.read(f.input.namespace, f.input.scope).phase, "finalize");
    const calls = f.calls();
    const result = await runFormaAgent({ ...f.input, resume: true });
    assert.equal(result.agent.status, "completed");
    assert.equal(f.calls(), calls);
    assert.equal(result.record.assessment.summary, "Проверено по исходнику и размерам.");
  }
);
test(
  "real autonomous loop repairs a wrong size and keeps all built versions",
  { skip: !root },
  async () => {
    const f = fixture("repair", [
      { action: "build", source: "body = box(3,1,1)", summary: "Первая версия" },
      { action: "accept", summary: "Ложно принят неверный размер" },
      { action: "build", source: "body = box(2,1,1)", summary: "Размер исправлен" },
      {
        action: "accept",
        summary: "Размеры и исходник соответствуют задаче; изображение не получено."
      }
    ]);
    const result = await runFormaAgent(f.input);
    assert.equal(result.agent.status, "completed");
    assert.deepEqual(result.record.analysis.bounds.size, [2, 1, 1]);
    assert.equal(result.record.assessment.preview_used, false);
    assert.equal(f.history.list(f.input.namespace, f.input.scope).length, 3);
    assert.equal(f.calls(), 4);
    assert.equal(f.journal.read("another-owner", f.input.scope), null);
    assert.equal(f.journal.read(f.input.namespace, "other-project"), null);
  }
);
test(
  "recovery consumes a saved model reply without another paid turn",
  { skip: !root },
  async () => {
    const f = fixture("recover", [{ action: "accept", summary: "Готово по размерам." }]);
    f.journal.write(f.input.namespace, f.input.scope, {
      format: "kosmora.forma.agent.v1",
      id: f.input.id,
      goal: f.input.goal,
      source: f.input.source,
      dimensions: [2, 1, 1],
      status: "paused",
      phase: "generate",
      calls: 1,
      builds: 0,
      failures: {},
      use_preview: false,
      pending: {
        response: JSON.stringify({
          action: "build",
          source: "body = box(2,1,1)",
          summary: "Готов исходник"
        })
      }
    });
    // The fake client must emulate the production client's replay cache.
    const original = f.input.client.turn;
    f.input.client.turn = async (state, save, signal) =>
      state.pending.response ?? original(state, save, signal);
    const result = await runFormaAgent({ ...f.input, resume: true });
    assert.equal(result.agent.status, "completed");
    assert.equal(f.calls(), 1);
    assert.equal(result.agent.calls, 2);
  }
);
test(
  "three repeated invalid decisions stop without losing a successful baseline",
  { skip: !root },
  async () => {
    const f = fixture("stalled", [null, null, null]);
    await assert.rejects(runFormaAgent(f.input), /STALLED/);
    assert.equal(f.calls(), 3);
    assert.equal(f.history.list(f.input.namespace, f.input.scope).length, 1);
    assert.equal(f.journal.read(f.input.namespace, f.input.scope).status, "failed");
  }
);
test(
  "cancellation and identity changes fence every later build and result",
  { skip: !root },
  async () => {
    const f = fixture("cancel", []);
    let builds = 0;
    f.input.build = async () => {
      builds++;
      f.controller.abort();
      throw Error("cancel");
    };
    await assert.rejects(runFormaAgent(f.input));
    assert.equal(f.calls(), 0);
    assert.equal(builds, 1);
    const other = fixture("identity", []);
    other.input.current = () => false;
    await assert.rejects(runFormaAgent(other.input), /CANCELLED/);
    assert.equal(other.calls(), 0);
    assert.equal(other.journal.read(other.input.namespace, other.input.scope), null);
  }
);
