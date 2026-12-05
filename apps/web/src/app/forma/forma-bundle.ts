import { unzipSync, zipSync } from "fflate";
import type { ModelRecord } from "./forma-types";
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
const digest = async (data: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data as BufferSource)), (n) =>
    n.toString(16).padStart(2, "0")
  ).join("");
export async function exportFormaBundle(record: ModelRecord): Promise<Uint8Array> {
  const entries: Record<string, Uint8Array> = { "model.forma": encode(record.source) };
  if (
    record.files.length !== 3 ||
    new Set(record.files.map((file) => file.name)).size !== 3 ||
    (await digest(entries["model.forma"]!)) !== record.source_sha256
  )
    throw Error("FORMA_BUNDLE_INVALID");
  for (const file of record.files) {
    const bytes = decode(file.data);
    if (
      !["model.glb", "model.obj", "model.png"].includes(file.name) ||
      bytes.length !== file.bytes ||
      (await digest(bytes)) !== file.sha256
    )
      throw Error("FORMA_BUNDLE_INVALID");
    entries[file.name] = bytes;
  }
  entries["receipt.json"] = encode(
    JSON.stringify(
      {
        format: "kosmora.forma.bundle.v1",
        engine: record.engine,
        source_sha256: await digest(entries["model.forma"]!),
        files: record.files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })),
        analysis: record.analysis,
        assessment: record.assessment
      },
      null,
      2
    )
  );
  return zipSync(entries, { level: 1 });
}
/** Import restores source, never trust or execute a claimed receipt from an archive. */
export async function importFormaSource(name: string, bytes: Uint8Array): Promise<string> {
  let source = bytes;
  if (/\.zip$/i.test(name)) {
    if (bytes.length > 10000000) throw Error("FORMA_BUNDLE_TOO_LARGE");
    let total = 0;
    const seen = new Set<string>();
    const names = new Set(["model.forma", "model.glb", "model.obj", "model.png", "receipt.json"]);
    const archive = unzipSync(bytes, {
      filter: (file) => {
        total += file.originalSize;
        if (
          !names.has(file.name) ||
          seen.has(file.name) ||
          file.originalSize > 8000000 ||
          total > 12000000
        )
          throw Error("FORMA_BUNDLE_INVALID");
        seen.add(file.name);
        return true;
      }
    });
    if (Object.keys(archive).length !== 5 || !archive["model.forma"] || !archive["receipt.json"])
      throw Error("FORMA_BUNDLE_INVALID");
    const receipt = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(archive["receipt.json"])
    ) as {
      format: string;
      source_sha256: string;
      files: { name: string; bytes: number; sha256: string }[];
    };
    if (
      receipt.format !== "kosmora.forma.bundle.v1" ||
      !Array.isArray(receipt.files) ||
      receipt.files.length !== 3 ||
      new Set(receipt.files.map((file) => file.name)).size !== 3 ||
      (await digest(archive["model.forma"])) !== receipt.source_sha256
    )
      throw Error("FORMA_BUNDLE_INVALID");
    for (const file of receipt.files) {
      const data = archive[file.name];
      if (
        !["model.glb", "model.obj", "model.png"].includes(file.name) ||
        !data ||
        data.length !== file.bytes ||
        (await digest(data)) !== file.sha256
      )
        throw Error("FORMA_BUNDLE_INVALID");
    }
    source = archive["model.forma"];
  } else if (!/\.forma$/i.test(name)) throw Error("FORMA_SOURCE_REJECTED");
  if (!source.length || source.length > 32000) throw Error("FORMA_SOURCE_REJECTED");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(source);
  if (!text.trim() || /\b(?:load|import|include)\b/i.test(text) || text.includes("\0"))
    throw Error("FORMA_SOURCE_REJECTED");
  return text;
}
