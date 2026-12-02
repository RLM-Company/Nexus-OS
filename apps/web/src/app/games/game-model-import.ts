import { GAME_MODEL_MAX_BYTES } from "@cosmora/contracts/game-project-v2";
import { parseObjLite } from "./game-3d-renderer";

export type ImportedModel = { name: string; format: "obj-lite"; data: string };

const OBJ_NAME = /^[A-Za-z0-9._-]{1,80}\.obj$/i;
const FACE_INDEX = /^[0-9]+$/;

/**
 * Convert a bounded Wavefront OBJ file into the inert `obj-lite` dialect the
 * v2 contract accepts: `v x y z` vertices and `f a b c` triangle faces with
 * 1-based indices. Metadata lines (o/g/s/usemtl/mtllib/vn/vt/...) are dropped,
 * quads and polygons are triangulated as fans, texture/normal indices in
 * `f a/b/c` forms are ignored. The converted data is re-parsed with the
 * production parser, so the 2048-vertex / 4096-face limits and the numeric
 * bounds are enforced before anything reaches a project.
 */
export function importObjModel(name: string, bytes: Uint8Array): ImportedModel {
  if (!OBJ_NAME.test(name)) throw Error("MODEL_NAME_REJECTED");
  if (!bytes.byteLength || bytes.byteLength > GAME_MODEL_MAX_BYTES)
    throw Error("MODEL_SIZE_REJECTED");
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Error("MODEL_ENCODING_REJECTED");
  }
  if (source.includes("\0")) throw Error("MODEL_ENCODING_REJECTED");
  const vertices: number = countVertices(source);
  const lines: string[] = [];
  let faces = 0;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    if (parts[0] === "v") {
      if (parts.length !== 4) throw Error("MODEL_CONTENT_REJECTED");
      lines.push(line);
      continue;
    }
    if (parts[0] === "f") {
      // `f i/j/k` forms keep the vertex index only; negative (relative)
      // indices are not supported by obj-lite and are rejected outright.
      const indices = parts.slice(1).map((token) => token.split("/")[0]!);
      if (
        indices.length < 3 ||
        indices.some(
          (token) => !FACE_INDEX.test(token) || Number(token) < 1 || Number(token) > vertices
        )
      )
        throw Error("MODEL_CONTENT_REJECTED");
      for (let corner = 1; corner + 1 < indices.length; corner += 1) {
        lines.push(`f ${indices[0]} ${indices[corner]} ${indices[corner + 1]}`);
        faces += 1;
        if (faces > 4096) throw Error("MODEL_LIMIT_REJECTED");
      }
      continue;
    }
    // Metadata and unsupported elements are dropped, not guessed.
  }
  if (!faces) throw Error("MODEL_CONTENT_REJECTED");
  const data = lines.join("\n");
  // The production parser is the single source of truth for the dialect.
  parseObjLite(data);
  return { name: name.slice(0, 80), format: "obj-lite", data };
}

function countVertices(source: string): number {
  let count = 0;
  for (const raw of source.split(/\r?\n/)) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0] === "v") count += 1;
  }
  return count;
}
