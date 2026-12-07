import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  FORMA_ENGINE_INTEGRITY,
  FORMA_ENGINE_WASM_SHA256
} from "@cosmora/contracts/forma-check-receipt";
import { assertFormaCheckResult } from "../src/forma-check-result.js";
import {
  computeCodeAgentSnapshotDigest,
  type CodeAgentWorkspaceResult
} from "../src/code-agent-workspace.js";

const files = [
  { path: "модели/корпус.forma", content: "body = box(2, 1, 1)" },
  { path: "README.md", content: "Reviewed package" }
];
const digest = computeCodeAgentSnapshotDigest(files);
const receipt = {
  format: "kosmora.forma.check-receipt.v1",
  result: "pass",
  commit_binding: digest,
  source: {
    path: files[0]!.path,
    sha256: createHash("sha256").update(files[0]!.content).digest("hex"),
    bytes: Buffer.byteLength(files[0]!.content)
  },
  tool: {
    name: "forma-3d@0.4.5",
    version: "0.4.5",
    integrity: FORMA_ENGINE_INTEGRITY,
    wasm_sha256: FORMA_ENGINE_WASM_SHA256
  },
  geometry: {
    format: "kosmora.forma.geometry.v1",
    unit: "m",
    coordinate_system: "Y_UP_METRES_V1",
    obj_sha256: "c".repeat(64),
    vertices: 24,
    triangles: 44,
    objects: 1,
    bounds: { min: [0, 0, 0], max: [2, 1, 1], size: [2, 1, 1] },
    surface_area: 10,
    boundary_edges: 0,
    non_manifold_edges: 0,
    degenerate_triangles: 0,
    warnings: [],
    limitations: "synthetic contract fixture"
  }
};
const result = (value: unknown = receipt): CodeAgentWorkspaceResult => ({
  status: "passed",
  exitCode: 0,
  stdout: JSON.stringify(value),
  stderr: "",
  snapshotDigest: digest,
  truncated: false,
  cleanupVerified: true,
  journal: []
});

describe("Forma exact-source publication proof", () => {
  it("pins the same runtime as the separately installed desktop tool", () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../../desktop/windows/forma-runtime.json", import.meta.url), "utf8")
    ) as { integrity: string; files: Record<string, string> };
    expect(manifest.integrity).toBe(FORMA_ENGINE_INTEGRITY);
    expect(manifest.files["wasm/forma.wasm"]).toBe(FORMA_ENGINE_WASM_SHA256);
    expect(() => assertFormaCheckResult(result(), files)).not.toThrow();
  });
  it("refuses stale sources, metadata and incomplete cleanup", () => {
    for (const changed of [
      [{ ...files[0]!, content: "body = box(3, 1, 1)" }, files[1]!],
      [files[0]!, { ...files[1]!, content: "different package" }]
    ])
      expect(() => assertFormaCheckResult(result(), changed)).toThrow();
    for (const changed of [
      { cleanupVerified: false },
      { truncated: true },
      { stdout: "" },
      { stdout: JSON.stringify(receipt) + "\n" + JSON.stringify(receipt) }
    ])
      expect(() => assertFormaCheckResult({ ...result(), ...changed }, files)).toThrow();
  });
  it("refuses another tool, source bytes, path or snapshot binding", () => {
    for (const changed of [
      { ...receipt, tool: { ...receipt.tool, integrity: "sha512-other=" } },
      { ...receipt, tool: { ...receipt.tool, wasm_sha256: "a".repeat(64) } },
      { ...receipt, tool: { ...receipt.tool, name: "unreviewed-tool" } },
      { ...receipt, source: { ...receipt.source, bytes: 1 } },
      { ...receipt, source: { ...receipt.source, sha256: "a".repeat(64) } },
      { ...receipt, source: { ...receipt.source, path: "other.forma" } },
      { ...receipt, commit_binding: "a".repeat(64) }
    ])
      expect(() => assertFormaCheckResult(result(changed), files)).toThrow();
  });
});
