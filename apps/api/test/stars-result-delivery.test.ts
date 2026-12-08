import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import type { WorkDag } from "@cosmora/contracts";
import { describe, expect, it } from "vitest";
import { buildWorkResultsArchive } from "../src/work-results-archive.js";
import {
  acceptResult,
  assertArtifact,
  emptyLedger,
  inspectResult,
  recordResult,
  reviseResult,
  reviewResult
} from "../src/stars-result-ledger.js";

function unzip(buffer: Buffer): Map<string, Buffer> {
  const end = buffer.length - 22;
  expect(buffer.readUInt32LE(end)).toBe(0x06054b50);
  let cursor = buffer.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    expect(buffer.readUInt32LE(cursor)).toBe(0x02014b50);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const local = buffer.readUInt32LE(cursor + 42);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const bytes = buffer.subarray(start, start + size);
    expect(bytes.length).toBe(size);
    expect(crc32(bytes)).toBe(buffer.readUInt32LE(cursor + 16));
    files.set(name, bytes);
    cursor += 46 + nameLength + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
  }
  return files;
}

const graph = (name: string, version: number, sha256: string, bytes: number): WorkDag => ({
  id: "graph",
  project_id: "project",
  owner_id: "owner",
  actor_id: "owner",
  version,
  client_request_id: "req",
  title: "Отчёт поставщика",
  mode: "active",
  created_at: "2026-12-08T00:00:00Z",
  updated_at: "2026-12-08T00:00:00Z",
  events: [],
  nodes: [
    {
      id: "node-1",
      title: "Смета",
      goal: "Создать result.md",
      depends_on: [],
      status: "completed",
      blocked_reason: null,
      attempts: [],
      artifacts: [
        {
          id: "artifact-1",
          project_id: "project",
          work_id: "work-1",
          name,
          version,
          sha256,
          bytes,
          published: true,
          created_at: "2026-12-08T00:00:00Z"
        }
      ]
    }
  ]
});

describe("Stars 10 delivery pipeline", () => {
  it("carries exact versions, hashes and accepted files into a downloadable ZIP", () => {
    const ledger = emptyLedger();
    const v1Content = "Q1=200\nQ2=200\nTOTAL=400\n";
    const v1 = recordResult({
      ledger,
      id: "supplier",
      producer: "ex-a",
      input_versions: ["spec@1", "policy@2"],
      artifact_ref: "artifact-1",
      content: v1Content,
      at: "2026-12-08T00:00:01Z"
    });
    reviewResult({
      ledger,
      id: "supplier",
      version: 1,
      author: "senior",
      notes: [{ id: "n1", severity: "minor", text: "Добавить валюту" }],
      at: "2026-12-08T00:00:02Z"
    });
    const v2Content = "Q1=200 RUB\nQ2=200 RUB\nTOTAL=400 RUB\n";
    const v2 = reviseResult({
      ledger,
      id: "supplier",
      addresses: "n1",
      producer: "ex-b",
      content: v2Content,
      at: "2026-12-08T00:00:03Z"
    });
    acceptResult({
      ledger,
      id: "supplier",
      version: 2,
      actor: "owner",
      decision: "accepted",
      reason: "итог и валюта проверены",
      at: "2026-12-08T00:00:04Z"
    });
    assertArtifact(v2, v2Content);

    const sha256 = createHash("sha256").update(v2Content, "utf8").digest("hex");
    const bytes = Buffer.byteLength(v2Content, "utf8");
    const zip = buildWorkResultsArchive(graph("result.md", v2.version, sha256, bytes), [
      {
        id: "artifact-1",
        project_id: "project",
        work_id: "work-1",
        name: "result.md",
        version: v2.version,
        sha256,
        bytes,
        published: true,
        created_at: "2026-12-08T00:00:03Z",
        content: v2Content,
        node_id: "node-1",
        title: "Смета",
        review: { verdict: "PASS", reason: "senior approved" },
        sources: []
      }
    ]);
    const files = unzip(zip);
    const manifest = JSON.parse(files.get("manifest.json")!.toString("utf8")) as {
      complete: boolean;
      files: Array<{ original_name: string; version: number; sha256: string; bytes: number }>;
    };
    expect(manifest.complete).toBe(true);
    expect(manifest.files).toMatchObject([
      { original_name: "result.md", version: 2, sha256, bytes }
    ]);

    const actual = [...files.entries()].find(([name]) => name.endsWith("result.md"))?.[1];
    expect(actual?.toString("utf8")).toBe(v2Content);
    expect(createHash("sha256").update(actual!).digest("hex")).toBe(v2.sha256);
    expect(inspectResult("result.md", actual!.toString("utf8"))).toMatchObject({
      kind: "markdown",
      opened: true
    });
    expect(v1.version).toBe(1);
  });
});
