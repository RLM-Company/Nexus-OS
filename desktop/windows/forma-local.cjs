"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const manifest = require("./forma-runtime.json");
const { verifyAnalysis } = require("./forma-geometry.cjs");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function validateSource(source) {
  if (typeof source !== "string" || !source.trim() || Buffer.byteLength(source) > 32000)
    throw Error("FORMA_SOURCE_REJECTED");
  if (/\b(?:load|include|import)\b/i.test(source))
    throw Error("FORMA_EXTERNAL_IMPORT_NOT_SUPPORTED");
  return source;
}
function verifyRuntime(root) {
  try {
    for (const [file, expected] of Object.entries(manifest.files)) {
      const target = path.join(root, file);
      if (fs.lstatSync(target).isSymbolicLink() || hash(fs.readFileSync(target)) !== expected)
        return false;
    }
    return true;
  } catch {
    return false;
  }
}
function verifyFiles(files) {
  if (!Array.isArray(files) || files.length !== 3) throw Error("FORMA_BAD_RESULT");
  const formats = ["glb", "obj", "png"];
  if (
    files.reduce(
      (sum, file) => sum + (typeof file.bytes === "number" ? file.bytes : 9_000_000),
      0
    ) > 8_000_000
  )
    throw Error("FORMA_OUTPUT_TOO_LARGE");
  for (const format of formats) {
    const file = files.find((f) => f.name === "model." + format);
    if (!file || typeof file.data !== "string" || file.data.length > 10_666_672)
      throw Error("FORMA_BAD_RESULT");
    const bytes = Buffer.from(file.data, "base64");
    if (
      !bytes.length ||
      bytes.length > 8_000_000 ||
      bytes.length !== file.bytes ||
      hash(bytes) !== file.sha256
    )
      throw Error("FORMA_BAD_RESULT");
    if (
      format === "glb" &&
      (bytes.length < 20 ||
        bytes.readUInt32LE(0) !== 0x46546c67 ||
        bytes.readUInt32LE(4) !== 2 ||
        bytes.readUInt32LE(8) !== bytes.length)
    )
      throw Error("FORMA_BAD_GLB");
    if (
      format === "png" &&
      !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    )
      throw Error("FORMA_BAD_PNG");
    if (
      format === "obj" &&
      (!/^v /m.test(bytes.toString("utf8")) || !/^f /m.test(bytes.toString("utf8")))
    )
      throw Error("FORMA_BAD_OBJ");
  }
  return files;
}
/** Download the exact standalone GPL tool, never npm scripts or floating latest. */
async function installRuntime(root, fetcher = fetch) {
  if (verifyRuntime(root)) return { ok: true, version: manifest.version };
  const response = await fetcher(manifest.tarball, {
    redirect: "error",
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok || Number(response.headers.get("content-length")) > 12_000_000)
    throw Error("FORMA_DOWNLOAD_FAILED");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 12_000_000) throw Error("FORMA_DOWNLOAD_TOO_LARGE");
    chunks.push(chunk);
  }
  const archive = Buffer.concat(chunks);
  if ("sha512-" + createHash("sha512").update(archive).digest("base64") !== manifest.integrity)
    throw Error("FORMA_DOWNLOAD_CHANGED");
  const tar = gunzipSync(archive, { maxOutputLength: 24_000_000 });
  const selected = new Map();
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, "");
    const length = Number.parseInt(
      header.subarray(124, 136).toString().replace(/\0.*$/s, "").trim(),
      8
    );
    if (!Number.isSafeInteger(length) || length < 0 || offset + 512 + length > tar.length)
      throw Error("FORMA_ARCHIVE_INVALID");
    const relative = name.startsWith("package/") ? name.slice(8) : "";
    if (Object.hasOwn(manifest.files, relative)) {
      if (![0, 48].includes(header[156]) || selected.has(relative))
        throw Error("FORMA_ARCHIVE_INVALID");
      const bytes = tar.subarray(offset + 512, offset + 512 + length);
      if (hash(bytes) !== manifest.files[relative]) throw Error("FORMA_DOWNLOAD_CHANGED");
      selected.set(relative, bytes);
    }
    offset += 512 + Math.ceil(length / 512) * 512;
  }
  if (selected.size !== Object.keys(manifest.files).length) throw Error("FORMA_ARCHIVE_INVALID");
  // All extraction targets are fixed manifest names, never upstream paths.
  for (const [file, bytes] of selected) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink())
      throw Error("FORMA_RUNTIME_CHANGED");
    fs.writeFileSync(target, bytes, { mode: 0o600 });
  }
  if (!verifyRuntime(root)) throw Error("FORMA_INSTALL_FAILED");
  return { ok: true, version: manifest.version };
}
function executeModel({ root, source, spawnWorker, signal, timeoutMs = 30000 }) {
  validateSource(source);
  if (signal?.aborted) return Promise.reject(Error("FORMA_CANCELLED"));
  if (!verifyRuntime(root)) return Promise.reject(Error("FORMA_NOT_INSTALLED"));
  return new Promise((resolve, reject) => {
    const child = spawnWorker(path.join(__dirname, "forma-worker.cjs"));
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      child.kill();
      if (error) reject(error);
      else resolve(value);
    };
    const cancel = () => finish(Error("FORMA_CANCELLED"));
    const timer = setTimeout(() => finish(Error("FORMA_TIMEOUT")), timeoutMs);
    signal?.addEventListener("abort", cancel, { once: true });
    child.once("error", () => finish(Error("FORMA_WORKER_FAILED")));
    child.once("exit", () => {
      if (!settled) finish(Error("FORMA_WORKER_EXITED"));
    });
    child.on("message", (value) => {
      try {
        if (!value?.ok) {
          const error = Error(value?.message || "FORMA_FAILED");
          error.spec = typeof value?.spec === "string" ? value.spec.slice(0, 16000) : "";
          throw error;
        }
        const files = verifyFiles(value.files);
        finish(null, {
          source_sha256: hash(source),
          engine: "forma-3d@" + manifest.version,
          files,
          analysis: verifyAnalysis(value.analysis, files),
          spec: typeof value.spec === "string" ? value.spec.slice(0, 16000) : ""
        });
      } catch (error) {
        finish(error);
      }
    });
    if (signal?.aborted) return cancel();
    if (child.postMessage) child.postMessage({ root, source });
    else child.send({ root, source });
  });
}
function createModelHistory({ directory, seal, open }) {
  const target = (namespace, scope) =>
    path.join(directory, hash(namespace + "\0" + scope) + ".sealed");
  const persist = (namespace, scope, records) => {
    const text = JSON.stringify(records);
    if (Buffer.byteLength(text) > 25000000) throw Error("FORMA_HISTORY_FULL");
    fs.mkdirSync(directory, { recursive: true });
    const file = target(namespace, scope),
      temp = file + "." + randomUUID() + ".tmp";
    fs.writeFileSync(temp, seal(text), { mode: 0o600 });
    fs.renameSync(temp, file);
  };
  return {
    clearAll() {
      if (!fs.existsSync(directory)) return;
      for (const name of fs.readdirSync(directory))
        if (/^[a-f0-9]{64}\.sealed$/.test(name)) fs.unlinkSync(path.join(directory, name));
    },
    list(namespace, scope) {
      const file = target(namespace, scope);
      if (!fs.existsSync(file)) return [];
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || stat.size > 40_000_000) throw Error("FORMA_HISTORY_INVALID");
      const value = JSON.parse(open(fs.readFileSync(file, "utf8")));
      if (!Array.isArray(value) || value.length > 64) throw Error("FORMA_HISTORY_INVALID");
      for (const record of value) {
        validateSource(record.source);
        if (record.source_sha256 !== hash(record.source)) throw Error("FORMA_HISTORY_INVALID");
        verifyFiles(record.files);
      }
      return value;
    },
    save(namespace, scope, source, result) {
      validateSource(source);
      if (result.source_sha256 !== hash(source)) throw Error("FORMA_HISTORY_INVALID");
      verifyFiles(result.files);
      const analysis = verifyAnalysis(result.analysis, result.files);
      const records = this.list(namespace, scope);
      const previous = records.at(-1);
      if (
        previous?.source_sha256 === hash(source) &&
        result.files.every((file, i) => file.sha256 === previous.files[i]?.sha256)
      ) {
        try {
          verifyAnalysis(previous.analysis, previous.files);
        } catch {
          previous.analysis = analysis;
          persist(namespace, scope, records);
        }
        return previous;
      }
      const record = {
        id: randomUUID(),
        created_at: new Date().toISOString(),
        source,
        source_sha256: result.source_sha256,
        engine: "forma-3d@" + manifest.version,
        files: result.files,
        analysis
      };
      if (records.length >= 64) throw Error("FORMA_HISTORY_FULL");
      const next = [...records, record];
      persist(namespace, scope, next);
      return record;
    },
    annotate(namespace, scope, id, assessment) {
      const records = this.list(namespace, scope),
        record = records.find((item) => item.id === id);
      if (!record) throw Error("FORMA_MODEL_NOT_FOUND");
      record.assessment = assessment;
      verifyAnalysis(record.analysis, record.files);
      persist(namespace, scope, records);
      return record;
    },
    remove(namespace, scope, id) {
      const records = this.list(namespace, scope).filter((record) => record.id !== id);
      persist(namespace, scope, records);
      return records;
    }
  };
}
module.exports = {
  manifest,
  hash,
  validateSource,
  verifyRuntime,
  verifyFiles,
  installRuntime,
  executeModel,
  createModelHistory
};
