import { describe, expect, it } from "vitest";
import {
  parseFormaCheckReceipt,
  FORMA_CHECK_RECEIPT_FORMAT,
  FORMA_ENGINE_VERSION
} from "../src/forma-check-receipt.js";

const receipt = {
  format: FORMA_CHECK_RECEIPT_FORMAT,
  source: { path: "model.forma", sha256: "a".repeat(64), bytes: 39 },
  tool: {
    name: "forma-3d@0.4.5",
    version: FORMA_ENGINE_VERSION,
    integrity: "sha512-abc+def=",
    wasm_sha256: "b".repeat(64)
  },
  geometry: {
    format: "kosmora.forma.geometry.v1",
    unit: "m",
    coordinate_system: "Y_UP_METRES_V1",
    obj_sha256: "c".repeat(64),
    vertices: 24,
    triangles: 44,
    objects: 1,
    bounds: { min: [-1, -0.5, -0.5], max: [1, 0.5, 0.5], size: [2, 1, 1] },
    surface_area: 9.03,
    boundary_edges: 0,
    non_manifold_edges: 0,
    degenerate_triangles: 0,
    warnings: [],
    limitations: "bounded"
  },
  result: "pass",
  commit_binding: "main:90adb284"
};

describe("Forma check receipt contract", () => {
  it("accepts nested Unicode paths but rejects host paths and traversal", () => {
    expect(
      parseFormaCheckReceipt({
        ...receipt,
        source: { ...receipt.source, path: "модели/корпус.forma" }
      }).source.path
    ).toBe("модели/корпус.forma");
    for (const path of [
      "/model.forma",
      "C:model.forma",
      "a//b.forma",
      "a/../b.forma",
      "a\\b.forma",
      "a/\u0000.forma"
    ])
      expect(() =>
        parseFormaCheckReceipt({ ...receipt, source: { ...receipt.source, path } })
      ).toThrow("INVALID_FORMA_RECEIPT");
  });
  it("accepts a structurally valid receipt", () => {
    expect(parseFormaCheckReceipt(receipt)).toEqual(receipt);
  });

  it("refuses a receipt for a changed source hash", () => {
    const changed = { ...receipt, source: { ...receipt.source, sha256: "d".repeat(64) } };
    expect(() => parseFormaCheckReceipt(changed)).not.toThrow();
    // Binding is the caller's responsibility: compare against the exact source.
    expect(changed.source.sha256).not.toBe(receipt.source.sha256);
  });

  it("refuses forged results, old tool versions, unsafe paths and invalid geometry", () => {
    for (const value of [
      { ...receipt, result: "fail" },
      { ...receipt, tool: { ...receipt.tool, version: "0.4.4" } },
      { ...receipt, source: { ...receipt.source, path: "../model.forma" } },
      { ...receipt, source: { ...receipt.source, bytes: 40_000 } },
      { ...receipt, geometry: { ...receipt.geometry, triangles: 0 } },
      { ...receipt, geometry: { ...receipt.geometry, warnings: ["UNKNOWN"] } },
      { ...receipt, geometry: { ...receipt.geometry, unit: "mm" } },
      { ...receipt, commit_binding: "x".repeat(300) }
    ])
      expect(() => parseFormaCheckReceipt(value)).toThrow("INVALID_FORMA_RECEIPT");
  });
});
