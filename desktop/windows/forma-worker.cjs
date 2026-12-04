"use strict";
// A separate local process. Only the verified, import-free WASM module interprets
// model source. No shell, filesystem loader, network imports or credentials.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createHash } = require("node:crypto");
const manifest = require("./forma-runtime.json");
const port = process.parentPort;
const send = (value) => (port ? port.postMessage(value) : process.send(value));
const receive = async (input) => {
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
    const session = engine.createSession();
    try {
      session.eval(source, { strict: true });
      const outputs = {
        glb: session.exportSceneBytes("glb"),
        obj: session.exportSceneBytes("obj"),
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
      send({ ok: true, files });
    } finally {
      session.free();
    }
  } catch (error) {
    send({ ok: false, message: String(error.message || "FORMA_FAILED").slice(0, 1000) });
  } finally {
    if (!port) process.disconnect();
  }
};
if (port) port.once("message", ({ data }) => void receive(data));
else process.once("message", (data) => void receive(data));
