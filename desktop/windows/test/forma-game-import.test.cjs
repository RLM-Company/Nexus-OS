"use strict";
const assert = require("node:assert/strict");
const { join } = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { test } = require("node:test");

const root = process.env.KOSMORA_FORMA_RUNTIME_ROOT;
const forma = require("../forma-local.cjs");
const geometry = require("../forma-geometry.cjs");

const spawnWorker = (script) =>
  spawn(process.execPath, [script], {
    stdio: ["ignore", "pipe", "inherit", "ipc"],
    env: {
      PATH: process.env.PATH || "",
      NODE_OPTIONS: "",
      KOSMORA_FORMA_RUNTIME_ROOT: process.env.KOSMORA_FORMA_RUNTIME_ROOT || ""
    }
  });

async function build(source) {
  assert.ok(root, "KOSMORA_FORMA_RUNTIME_ROOT is required for the real WASM slice");
  assert.equal(forma.verifyRuntime(root), true, "FORMA_NOT_INSTALLED");
  return forma.executeModel({ root, source, spawnWorker, timeoutMs: 30000 });
}

test(
  "a real Forma OBJ imports into the game project and survives exact reopen",
  { skip: !root },
  async () => {
    const built = await build('body = box(2, 1, 1) | bevel("all", 0.1)');
    const obj = built.files.find((file) => file.name === "model.obj");
    assert.ok(obj);
    const inspection = geometry.inspectGeometry(built.files);
    assert.equal(inspection.unit, "m");
    assert.deepEqual(inspection.bounds.size, [2, 1, 1]);
    assert.equal(inspection.triangles, built.analysis.triangles);
    assert.equal(inspection.obj_sha256, built.analysis.obj_sha256);

    // The production browser importer is TypeScript; use tsx to load exactly the
    // same module the Games editor calls, not a reimplementation.
    const modulePath = join(
      __dirname,
      "..",
      "..",
      "..",
      "apps",
      "web",
      "src",
      "app",
      "games",
      "game-model-import.ts"
    );
    const program = [
      "import(" +
        JSON.stringify("file:///" + modulePath.replaceAll("\\", "/")) +
        ").then((module) => {",
      "const bytes = Uint8Array.from(Buffer.from(process.argv[1], 'base64'));",
      "const importer = module.importObjModel ?? module.default?.importObjModel;",
      "const model = importer('model.obj', bytes);",
      "process.stdout.write(JSON.stringify(model));",
      "});"
    ].join("\n");
    const tsx = join(
      __dirname,
      "..",
      "..",
      "..",
      "node_modules",
      ".pnpm",
      "tsx@4.20.6",
      "node_modules",
      "tsx",
      "dist",
      "cli.mjs"
    );
    const result = spawnSync(
      process.execPath,
      [
        tsx,
        "--conditions=development",
        "-e",
        program,
        Buffer.from(obj.data, "base64").toString("base64")
      ],
      { encoding: "utf8", cwd: join(__dirname, "..", "..", ".."), timeout: 30000 }
    );
    assert.equal(result.status, 0, result.stderr);
    const model = JSON.parse(result.stdout);
    assert.equal(model.name, "model.obj");
    assert.equal(model.format, "obj-lite");
    assert.ok(model.data.length > 0);
    assert.ok(model.data.length <= 128 * 1024);
    assert.ok((model.data.match(/^f /gm) || []).length <= 4096);
    assert.ok((model.data.match(/^v /gm) || []).length <= 2048);

    // Project JSON round-trip: the imported model is inert structured data, and a
    // reopened project holds exactly the same bytes.
    const project = {
      format: "kosmora.game-project.v2",
      title: "Forma model game",
      files: {
        scene_html: "<h1>Forma scene</h1>",
        styles_css: "body{margin:0}",
        game_js: "game.onUpdate=(dt)=>{};"
      },
      launch: { runtime: "web3d_sandbox", auto_start: false },
      assets: [],
      scenes: [{ id: "menu", title: "Menu", html: "<p>Start</p>" }],
      model
    };
    const json = JSON.stringify(project, null, 2);
    const reopened = JSON.parse(json);
    assert.equal(reopened.model.data, model.data);
    assert.match(reopened.model.data, /^v /m);
    assert.match(reopened.model.data, /^f /m);
    // Unmodified neighbours survive the round-trip byte-for-byte.
    assert.equal(reopened.files.game_js, "game.onUpdate=(dt)=>{};");
    assert.equal(reopened.scenes[0].html, "<p>Start</p>");
  }
);

test(
  "a corrupted real OBJ is rejected before entering the game project",
  { skip: !root },
  async () => {
    const built = await build("body = box(1, 1, 1)");
    const obj = built.files.find((file) => file.name === "model.obj");
    const broken = Buffer.from(obj.data, "base64").toString("utf8").replace("v ", "v NaN ");
    assert.throws(
      () =>
        geometry.inspectGeometry([
          { name: "model.obj", data: Buffer.from(broken).toString("base64") }
        ]),
      /FORMA_NONFINITE_GEOMETRY/
    );
  }
);
