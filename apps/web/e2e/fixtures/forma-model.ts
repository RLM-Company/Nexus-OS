import { createHash } from "node:crypto";
import type { ModelRecord } from "../../src/app/forma/forma-types";
export function formaFixtureFiles() {
  const binary = Buffer.alloc(36);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => binary.writeFloatLE(value, index * 4));
  const json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteLength: binary.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }
    ]
  });
  const text = Buffer.from(json.padEnd(Math.ceil(Buffer.byteLength(json) / 4) * 4, " "));
  const glb = Buffer.alloc(12 + 8 + text.length + 8 + binary.length);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(glb.length, 8);
  glb.writeUInt32LE(text.length, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  text.copy(glb, 20);
  glb.writeUInt32LE(binary.length, 20 + text.length);
  glb.writeUInt32LE(0x004e4942, 24 + text.length);
  binary.copy(glb, 28 + text.length);
  return [
    ["model.glb", glb],
    ["model.obj", Buffer.from("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")],
    [
      "model.png",
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64"
      )
    ]
  ].map(([name, bytes]) => ({
    name: name as string,
    bytes: (bytes as Buffer).length,
    data: (bytes as Buffer).toString("base64"),
    sha256: createHash("sha256")
      .update(bytes as Buffer)
      .digest("hex")
  }));
}
export function formaFixtureRecord(source: string): ModelRecord {
  return {
    id: "fixture-version",
    created_at: "2026-12-05T00:00:00Z",
    source,
    source_sha256: createHash("sha256").update(source).digest("hex"),
    engine: "deterministic-browser-fixture",
    files: formaFixtureFiles(),
    analysis: {
      unit: "m",
      coordinate_system: "Y_UP_METRES_V1",
      vertices: 3,
      triangles: 1,
      bounds: { min: [0, 0, 0], max: [1, 1, 0], size: [1, 1, 0] },
      warnings: ["OPEN_EDGES"],
      limitations: "Synthetic browser fixture; not a WASM acceptance."
    }
  };
}
