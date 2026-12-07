"use strict";
// A separate local process. Only the verified, import-free WASM module interprets
// model source. No shell, filesystem loader, network imports or credentials.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createHash } = require("node:crypto");
const manifest = require("./forma-runtime.json");
const { inspectGeometry } = require("./forma-geometry.cjs");
const threadPort = require("node:worker_threads").parentPort;
const port = threadPort || process.parentPort;
const send = (value) => (port ? port.postMessage(value) : process.send(value));
const receive = async (input) => {
  let spec = "";
  try {
    const { root, source } = input;
    for (const [file, expected] of Object.entries(manifest.files)) {
      const bytes = fs.readFileSync(path.join(root, file));
      if (createHash("sha256").update(bytes).digest("hex") !== expected)
        throw Error("FORMA_RUNTIME_CHANGED");
    }
    const { loadForma } = await import(pathToFileURL(path.join(root, "lib/edge.mjs")).href);
    const wasm = fs.readFileSync(path.join(root, "wasm/forma.wasm"));
    const module = await WebAssembly.compile(wasm);
    if (WebAssembly.Module.imports(module).length) throw Error("FORMA_HOST_IMPORT_REJECTED");
    const engine = await loadForma(module);
    spec = engine.spec().slice(0, 16000);
    const session = engine.createSession();
    try {
      const observation = session.eval(source, { strict: true });
      const unit = /\bunit=([a-z]+)\b/.exec(observation.text || "")?.[1] || "m";
      const scale = { m: 1, cm: 0.01, mm: 0.001, um: 0.000001, in: 0.0254, ft: 0.3048 }[unit];
      if (!scale) throw Error("FORMA_UNIT_UNSUPPORTED");
      // Forma's OBJ is authoring-space Z-up; GLB is metres/Y-up. Normalize the
      // OBJ to the same frame so the Games scene, exports and measurements agree.
      const rawObj = Buffer.from(session.exportSceneBytes("obj")).toString("utf8");
      const obj =
        "# Kosmora: metres, Y-up; normalized from Forma authoring coordinates.\n" +
        rawObj
          .split(/\r?\n/)
          .map((line) => {
            if (!/^(?:v|vn)\s/.test(line)) return line;
            const [kind, ...numbers] = line.trim().split(/\s+/);
            const [x, y, z] = numbers.map(Number),
              factor = kind === "v" ? scale : 1;
            if (![x, y, z].every(Number.isFinite)) throw Error("FORMA_NONFINITE_GEOMETRY");
            return (
              kind +
              " " +
              [x * factor, z * factor, -y * factor].map((n) => (Object.is(n, -0) ? 0 : n)).join(" ")
            );
          })
          .join("\n");
      const outputs = {
        glb: session.exportSceneBytes("glb"),
        obj: Buffer.from(obj),
        png: session.exportScenePngBytes(512, "quad")
      };
      const files = Object.entries(outputs).map(([format, value]) => {
        const bytes = Buffer.from(value);
        if (!bytes.length || bytes.length > 8_000_000) throw Error("FORMA_OUTPUT_TOO_LARGE");
        return {
          name: "model." + format,
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          data: bytes.toString("base64")
        };
      });
      send({ ok: true, files, spec, analysis: inspectGeometry(files) });
    } finally {
      session.free();
    }
  } catch (error) {
    send({ ok: false, message: String(error.message || "FORMA_FAILED").slice(0, 1000), spec });
  } finally {
    if (!port) process.disconnect();
  }
};
if (threadPort) threadPort.once("message", (data) => void receive(data));
else if (port) port.once("message", ({ data }) => void receive(data));
else process.once("message", (data) => void receive(data));
