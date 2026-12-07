/**
 * Contract of the Koscode publication receipt for `.forma`-only sources.
 *
 * This is a minimal, additive leaf: it does not grant permissions and does not
 * execute geometry. A receipt is only meaningful when it was produced by the
 * separately installed pinned Forma runtime after a real WASM build and an
 * independent geometry inspection (see scripts/check-forma-repository.cjs).
 *
 * OC2's Koscode runner can validate the shape and binding before issuing a
 * publication token. A changed source hash makes any older receipt invalid.
 */
export const FORMA_CHECK_RECEIPT_FORMAT = "kosmora.forma.check-receipt.v1" as const;
export const FORMA_GEOMETRY_FORMAT = "kosmora.forma.geometry.v1" as const;
export const FORMA_ENGINE_VERSION = "0.4.5" as const;
export const FORMA_ENGINE_INTEGRITY =
  "sha512-K4qMpTNS9VO/uPjDF1jLlk/D22ru4sFW1v0Jpt5Zx3dLZ8TxLXSEtuqwOz7OWpZ67fKGBkjBdXXNDKC2BlyjIw==" as const;
export const FORMA_ENGINE_WASM_SHA256 =
  "a07b19d11c4f038198c7e8f1292bda5ead1aad09ec716907d068362d560a18a9" as const;
export const FORMA_GEOMETRY_COORDINATE_SYSTEM = "Y_UP_METRES_V1" as const;

const SHA256 = /^[a-f0-9]{64}$/u;
const validPath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 240 &&
  /\.forma$/iu.test(value) &&
  !value.includes("\\") &&
  !value.includes(":") &&
  ![...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) &&
  !value.split("/").some((part) => !part || part === "." || part === "..");

export type FormaCheckReceipt = {
  format: typeof FORMA_CHECK_RECEIPT_FORMAT;
  source: { path: string; sha256: string; bytes: number };
  tool: {
    name: string;
    version: string;
    integrity: string;
    wasm_sha256: string;
  };
  geometry: {
    format: typeof FORMA_GEOMETRY_FORMAT;
    unit: "m";
    coordinate_system: typeof FORMA_GEOMETRY_COORDINATE_SYSTEM;
    obj_sha256: string;
    vertices: number;
    triangles: number;
    objects: number;
    bounds: {
      min: number[];
      max: number[];
      size: number[];
    };
    surface_area: number;
    boundary_edges: number;
    non_manifold_edges: number;
    degenerate_triangles: number;
    warnings: string[];
    limitations: string;
  };
  result: "pass";
  commit_binding?: string;
};

/** Bounded structural validation. Uses JSON.parse of untrusted text only. */
export function parseFormaCheckReceipt(value: unknown): FormaCheckReceipt {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("INVALID_FORMA_RECEIPT");
  const r = value as Partial<FormaCheckReceipt>;
  if (
    r.format !== FORMA_CHECK_RECEIPT_FORMAT ||
    r.result !== "pass" ||
    !r.source ||
    !validPath(r.source.path) ||
    !SHA256.test(r.source.sha256) ||
    !Number.isSafeInteger(r.source.bytes) ||
    r.source.bytes <= 0 ||
    r.source.bytes > 32_000 ||
    !r.tool ||
    r.tool.version !== FORMA_ENGINE_VERSION ||
    !/^sha512-[A-Za-z0-9+/=]+$/u.test(r.tool.integrity) ||
    !SHA256.test(r.tool.wasm_sha256)
  )
    throw Error("INVALID_FORMA_RECEIPT");
  const g = r.geometry;
  if (
    !g ||
    g.format !== FORMA_GEOMETRY_FORMAT ||
    g.unit !== "m" ||
    g.coordinate_system !== FORMA_GEOMETRY_COORDINATE_SYSTEM ||
    !SHA256.test(g.obj_sha256) ||
    !Number.isSafeInteger(g.vertices) ||
    g.vertices < 3 ||
    !Number.isSafeInteger(g.triangles) ||
    g.triangles < 1 ||
    !Number.isFinite(g.surface_area) ||
    g.surface_area <= 0 ||
    !Array.isArray(g.warnings) ||
    g.warnings.length > 8 ||
    g.warnings.some(
      (warning) => !["OPEN_EDGES", "NON_MANIFOLD_EDGES", "DEGENERATE_TRIANGLES"].includes(warning)
    )
  )
    throw Error("INVALID_FORMA_RECEIPT");
  for (const key of ["min", "max", "size"])
    if (
      !Array.isArray(g.bounds?.[key as "min" | "max" | "size"]) ||
      g.bounds[key as "min" | "max" | "size"].length !== 3 ||
      g.bounds[key as "min" | "max" | "size"].some(
        (n) => typeof n !== "number" || !Number.isFinite(n)
      )
    )
      throw Error("INVALID_FORMA_RECEIPT");
  if (
    r.commit_binding !== undefined &&
    (typeof r.commit_binding !== "string" || r.commit_binding.length > 200)
  )
    throw Error("INVALID_FORMA_RECEIPT");
  return r as FormaCheckReceipt;
}
