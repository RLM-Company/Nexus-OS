"use strict";
const { createHash } = require("node:crypto");
/** Independent inspection of exported geometry, not an artistic acceptance. */
function inspectGeometry(files) {
  const file = files.find((item) => item.name === "model.obj");
  if (!file) throw Error("FORMA_BAD_OBJ");
  const vertices = [],
    faces = [];
  let object = 0;
  const faceObjects = [];
  for (const raw of Buffer.from(file.data, "base64").toString("utf8").split(/\r?\n/)) {
    const parts = raw.trim().split(/\s+/);
    if (parts[0] === "o") object++;
    else if (parts[0] === "v") {
      const point = parts.slice(1).map(Number);
      if (point.length !== 3 || point.some((value) => !Number.isFinite(value)))
        throw Error("FORMA_NONFINITE_GEOMETRY");
      vertices.push(point);
    } else if (parts[0] === "f") {
      const indices = parts.slice(1).map((token) => Number(token.split("/")[0]) - 1);
      if (indices.length < 3 || indices.some((value) => !Number.isSafeInteger(value) || value < 0))
        throw Error("FORMA_BAD_OBJ");
      for (let i = 1; i + 1 < indices.length; i++) {
        faces.push([indices[0], indices[i], indices[i + 1]]);
        faceObjects.push(object);
      }
    }
  }
  if (!vertices.length || !faces.length) throw Error("FORMA_EMPTY_GEOMETRY");
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (const point of vertices)
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  const edges = new Map(),
    positions = vertices.map((point) => point.map((n) => (Object.is(n, -0) ? 0 : n)).join(","));
  let degenerate = 0,
    area = 0;
  for (const [faceIndex, face] of faces.entries()) {
    if (face.some((index) => !vertices[index])) throw Error("FORMA_BAD_OBJ");
    const [a, b, c] = face.map((index) => vertices[index]);
    const u = b.map((n, i) => n - a[i]),
      v = c.map((n, i) => n - a[i]);
    const cross = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const triangleArea = Math.hypot(...cross) / 2;
    if (!Number.isFinite(triangleArea)) throw Error("FORMA_NONFINITE_GEOMETRY");
    if (triangleArea === 0) degenerate++;
    area += triangleArea;
    for (let i = 0; i < 3; i++) {
      const pair =
        faceObjects[faceIndex] +
        ":" +
        [positions[face[i]], positions[face[(i + 1) % 3]]].sort().join("|");
      edges.set(pair, (edges.get(pair) || 0) + 1);
    }
  }
  if (degenerate === faces.length || !Number.isFinite(area)) throw Error("FORMA_EMPTY_GEOMETRY");
  const boundary = [...edges.values()].filter((count) => count === 1).length;
  const nonManifold = [...edges.values()].filter((count) => count > 2).length;
  return {
    format: "kosmora.forma.geometry.v1",
    unit: "m",
    coordinate_system: "Y_UP_METRES_V1",
    obj_sha256: createHash("sha256").update(Buffer.from(file.data, "base64")).digest("hex"),
    vertices: vertices.length,
    triangles: faces.length,
    objects: new Set(faceObjects).size,
    bounds: { min, max, size: max.map((value, i) => value - min[i]) },
    surface_area: area,
    boundary_edges: boundary,
    non_manifold_edges: nonManifold,
    degenerate_triangles: degenerate,
    warnings: [
      ...(boundary ? ["OPEN_EDGES"] : []),
      ...(nonManifold ? ["NON_MANIFOLD_EDGES"] : []),
      ...(degenerate ? ["DEGENERATE_TRIANGLES"] : [])
    ],
    limitations:
      "No self-intersection, material, physical strength or artistic verification. Edge counts use exact exported positions within each OBJ object; contacts between objects are not topology defects."
  };
}
function dimensionsMatch(analysis, expected) {
  return (
    !expected ||
    expected.every(
      (value, i) => Math.abs(analysis.bounds.size[i] - value) <= Math.max(0.000001, value * 0.0001)
    )
  );
}
function verifyAnalysis(analysis, files) {
  if (
    !analysis ||
    analysis.format !== "kosmora.forma.geometry.v1" ||
    analysis.unit !== "m" ||
    analysis.coordinate_system !== "Y_UP_METRES_V1" ||
    !Number.isSafeInteger(analysis.vertices) ||
    analysis.vertices < 3 ||
    !Number.isSafeInteger(analysis.triangles) ||
    analysis.triangles < 1 ||
    !Number.isFinite(analysis.surface_area) ||
    analysis.surface_area <= 0 ||
    !Array.isArray(analysis.warnings) ||
    analysis.warnings.some(
      (w) => !["OPEN_EDGES", "NON_MANIFOLD_EDGES", "DEGENERATE_TRIANGLES"].includes(w)
    ) ||
    analysis.obj_sha256 !== files.find((file) => file.name === "model.obj")?.sha256
  )
    throw Error("FORMA_BAD_ANALYSIS");
  for (const key of ["min", "max", "size"])
    if (
      !Array.isArray(analysis.bounds?.[key]) ||
      analysis.bounds[key].length !== 3 ||
      analysis.bounds[key].some((n) => !Number.isFinite(n))
    )
      throw Error("FORMA_BAD_ANALYSIS");
  for (let i = 0; i < 3; i++)
    if (
      analysis.bounds.size[i] < 0 ||
      Math.abs(analysis.bounds.max[i] - analysis.bounds.min[i] - analysis.bounds.size[i]) >
        Math.max(1e-8, analysis.bounds.size[i] * 1e-8)
    )
      throw Error("FORMA_BAD_ANALYSIS");
  return analysis;
}
module.exports = { inspectGeometry, dimensionsMatch, verifyAnalysis };
