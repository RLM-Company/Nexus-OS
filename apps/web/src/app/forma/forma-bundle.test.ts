import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { zipSync, unzipSync } from "fflate";
import { exportFormaBundle, importFormaSource } from "./forma-bundle";
import type { ModelRecord } from "./forma-types";
const source = "body = box(2,1,1)";
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const record = (): ModelRecord => ({
  id: "model-1",
  created_at: "2026-12-05T00:00:00Z",
  engine: "forma-3d@0.4.5",
  source,
  source_sha256: hash(source),
  files: ["glb", "obj", "png"].map((format) => {
    const bytes = Buffer.from(
      format === "obj" ? "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n" : "synthetic " + format
    );
    return {
      name: "model." + format,
      bytes: bytes.length,
      data: bytes.toString("base64"),
      sha256: hash(bytes)
    };
  })
});
it("exports a source-bound package and imports only source, without trusting geometry receipts", async () => {
  const archive = await exportFormaBundle(record());
  expect(await importFormaSource("asset.zip", archive)).toBe(source);
  expect(await importFormaSource("asset.forma", encode(source))).toBe(source);
  const content = unzipSync(archive);
  expect(Object.keys(content).sort()).toEqual([
    "model.forma",
    "model.glb",
    "model.obj",
    "model.png",
    "receipt.json"
  ]);
});
it("rejects modified sources, mismatched hashes, traversal and oversized archive members", async () => {
  const content = unzipSync(await exportFormaBundle(record()));
  content["model.forma"] = encode("changed source");
  await expect(importFormaSource("asset.zip", zipSync(content))).rejects.toThrow("INVALID");
  delete content["model.forma"];
  content["../model.forma"] = encode(source);
  await expect(importFormaSource("asset.zip", zipSync(content))).rejects.toThrow("INVALID");
  await expect(
    importFormaSource("asset.zip", zipSync({ "model.forma": new Uint8Array(8000001) }))
  ).rejects.toThrow("INVALID");
  await expect(exportFormaBundle({ ...record(), source_sha256: "a".repeat(64) })).rejects.toThrow(
    "INVALID"
  );
});
it("source import cannot request host files or binary execution", async () => {
  for (const [name, text] of [
    ["model.exe", source],
    ["model.forma", 'load("private.obj")'],
    ["model.forma", "\0"]
  ])
    await expect(importFormaSource(name!, encode(text!))).rejects.toThrow();
});
