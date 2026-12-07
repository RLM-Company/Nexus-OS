#!/usr/bin/env node
"use strict";
/**
 * Koscode publication check for repositories whose executable sources are
 * `.forma` files. This is NOT a JS/TS check: it builds each `.forma` source with
 * the separately installed, pinned Forma 0.4.5 runtime on the user's computer
 * and independently inspects the exported geometry. It never claims success
 * without a real WASM build and verified geometry.
 *
 * Contract for OC2 (Koscode runner): the result is a line-delimited JSON
 * receipt on stdout, one per source, with:
 *   format: "kosmora.forma.check-receipt.v1"
 *   source: { path, sha256, bytes }
 *   tool: { name, version, integrity }
 *   geometry: kosmora.forma.geometry.v1 analysis
 *   result: "pass" | "fail"
 *   commit_binding: optional opaque caller value echoed back verbatim
 *
 * A source hash change invalidates any older receipt: callers must bind the
 * receipt to the exact source_sha256 they checked. No filesystem paths,
 * arbitrary URLs or commands are accepted from the snapshot.
 *
 * Usage (operator/parent process, never repository code):
 *   KOSMORA_FORMA_RUNTIME_ROOT=<installed forma-3d> \
 *   node scripts/check-forma-repository.cjs < snapshot.json > receipt.jsonl
 *
 * Input JSON: { "files": [{ "path": "model.forma", "content": "..." }],
 *               "commit_binding"?: "..." }
 */
const { Worker } = require("node:worker_threads");
const { createHash } = require("node:crypto");
const { join } = require("node:path");
const {
  manifest,
  hash,
  validateSource,
  verifyRuntime,
  verifyFiles,
  executeModel
} = require("../desktop/windows/forma-local.cjs");
const { verifyAnalysis } = require("../desktop/windows/forma-geometry.cjs");

const RECEIPT_FORMAT = "kosmora.forma.check-receipt.v1";
const MAX_SOURCE_BYTES = 32_000;
const MAX_SOURCES = 16;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const parentController = new AbortController();
if (process.connected) process.once("disconnect", () => parentController.abort());
process.channel?.unref();

function readInput() {
  const chunks = [];
  let total = 0;
  const fd = 0;
  const fs = require("node:fs");
  const buffer = Buffer.alloc(65536);
  while (true) {
    const read = fs.readSync(fd, buffer, 0, buffer.length, null);
    if (!read) break;
    total += read;
    if (total > MAX_SNAPSHOT_BYTES) throw Error("FORMA_CHECK_SNAPSHOT_TOO_LARGE");
    chunks.push(Buffer.from(buffer.slice(0, read)));
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || !Array.isArray(value.files))
    throw Error("FORMA_CHECK_INVALID_INPUT");
  if (value.files.length > MAX_SOURCES) throw Error("FORMA_CHECK_SOURCE_LIMIT");
  if (
    value.commit_binding !== undefined &&
    (typeof value.commit_binding !== "string" || value.commit_binding.length > 200)
  )
    throw Error("FORMA_CHECK_INVALID_BINDING");
  const seen = new Set();
  const sources = [];
  for (const file of value.files) {
    if (
      !file ||
      typeof file.path !== "string" ||
      typeof file.content !== "string" ||
      file.path.length > 240 ||
      file.path.startsWith("/") ||
      file.path.includes("\\") ||
      file.path.includes(":") ||
      [...file.path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
      file.path.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw Error("FORMA_CHECK_UNSAFE_PATH");
    const key = file.path.toLowerCase();
    if (seen.has(key)) throw Error("FORMA_CHECK_DUPLICATE_PATH");
    seen.add(key);
    if (!/\.forma$/i.test(file.path)) {
      if (
        !/\.(?:md|txt)$/i.test(file.path) &&
        !/(?:^|\/)(?:LICENSE|\.gitignore|\.gitattributes)$/i.test(file.path)
      )
        throw Error("FORMA_CHECK_MIXED_EXECUTABLES");
      continue; // Metadata is digest-bound but is never evaluated as model source.
    }
    const bytes = Buffer.byteLength(file.content, "utf8");
    if (!bytes || bytes > MAX_SOURCE_BYTES) throw Error("FORMA_SOURCE_REJECTED");
    validateSource(file.content);
    sources.push({ path: file.path, content: file.content, bytes });
  }
  if (!sources.length) throw Error("NO_FORMASOURCE_CHECK_FILES");
  return { sources, commit_binding: value.commit_binding };
}

/** Pinned trusted worker in the checker process: killing the checker also ends
 * its WASM thread. No independently surviving descendant process is created. */
const spawnWorker = (script) => {
  const worker = new Worker(script, {
    resourceLimits: { maxOldGenerationSizeMb: 128 },
    env: {
      PATH: process.env.PATH || "",
      NODE_OPTIONS: "",
      KOSMORA_FORMA_RUNTIME_ROOT: process.env.KOSMORA_FORMA_RUNTIME_ROOT || ""
    }
  });
  worker.kill = () => {
    void worker.terminate();
  };
  return worker;
};

function buildReceipt(receipt, source, tool) {
  return {
    format: RECEIPT_FORMAT,
    source: { path: source.path, sha256: hash(source.content), bytes: source.bytes },
    tool,
    geometry: receipt.analysis,
    result: "pass",
    ...(receipt.commit_binding ? { commit_binding: receipt.commit_binding } : {})
  };
}

async function main() {
  const { sources, commit_binding } = readInput();
  const root = process.env.KOSMORA_FORMA_RUNTIME_ROOT;
  if (!root || !verifyRuntime(root)) throw Error("FORMA_NOT_INSTALLED");
  const tool = {
    name: `forma-3d@${manifest.version}`,
    version: manifest.version,
    integrity: manifest.integrity,
    wasm_sha256: manifest.files["wasm/forma.wasm"]
  };
  const controller = parentController;
  const onSignal = () => controller.abort();
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  const receipts = [];
  for (const source of sources) {
    if (controller.signal.aborted) throw Error("FORMA_CANCELLED");
    const produced = await executeModel({
      root,
      source: source.content,
      spawnWorker,
      signal: controller.signal,
      timeoutMs: 30_000
    });
    if (produced.source_sha256 !== hash(source.content)) throw Error("FORMA_RESULT_MISMATCH");
    // verifyAnalysis is called by executeModel; verifyFiles re-checks bytes/hashes.
    verifyFiles(produced.files);
    const geometry = verifyAnalysis(produced.analysis, produced.files);
    receipts.push(buildReceipt({ analysis: geometry, commit_binding }, source, tool));
  }
  for (const receipt of receipts) process.stdout.write(JSON.stringify(receipt) + "\n");
}

main()
  .catch((error) => {
    process.stderr.write((error && error.message ? error.message : "FORMA_CHECK_FAILED") + "\n");
    process.exitCode = 1;
  })
  .finally(() => {
    if (process.connected) process.disconnect();
  });
