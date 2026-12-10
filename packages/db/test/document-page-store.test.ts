import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openDatabase,
  runMigrations,
  DocumentSourceStore,
  DocumentPageStore
} from "../src/index.js";

const scope = { project_id: "p", owner_id: "owner" };
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
describe("durable source pages", () => {
  let db: ReturnType<typeof openDatabase>;
  let pages: DocumentPageStore;
  let binding: {
    source_id: string;
    original_sha256: string;
    total_pages: number;
    reader_version: string;
  };
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    const source = new DocumentSourceStore(db.sqlite);
    const data = Buffer.from("%PDF-synthetic");
    const id = randomUUID();
    source.begin(scope, { id, name: "sample.pdf", bytes: data.length, sha256: hash(data) });
    source.append(scope, id, 0, data, hash(data));
    pages = new DocumentPageStore(db.sqlite);
    binding = {
      source_id: id,
      original_sha256: hash(data),
      total_pages: 5000,
      reader_version: "reader-v1"
    };
    expect(() => pages.begin(scope, binding)).toThrow("CONFLICT");
    source.seal(scope, id);
  });
  afterEach(() => db.close());
  it("preserves exact text, explicit gaps and OCR provenance across reopen", () => {
    pages.begin(scope, binding);
    pages.put(scope, binding, { page: 1, state: "text", text: "A\r\nЯ 😀 " });
    pages.put(scope, binding, { page: 4999, state: "ocr", text: "неуверенный текст" });
    pages.put(scope, binding, { page: 5000, state: "failed" });
    const reopened = new DocumentPageStore(db.sqlite);
    expect(reopened.begin(scope, binding)).toEqual(binding);
    expect(reopened.read(scope, binding.source_id, 1)?.text).toBe("A\r\nЯ 😀 ");
    expect(reopened.read(scope, binding.source_id, 4999)?.state).toBe("ocr");
    const coverage = reopened.coverage(scope, binding.source_id);
    expect(coverage.pages).toHaveLength(5000);
    expect(coverage.pages[1]).toEqual({ page: 2, state: "pending" });
    expect(coverage.pages[4998]?.state).toBe("indexed");
    expect(coverage.pages[4999]?.state).toBe("failed");
    reopened.put(scope, binding, { page: 1, state: "text", text: "A\r\nЯ 😀 " });
    expect(() => reopened.put(scope, binding, { page: 1, state: "text", text: "changed" })).toThrow(
      "CONFLICT"
    );
    expect(() => reopened.begin(scope, { ...binding, reader_version: "reader-v2" })).toThrow(
      "CONFLICT"
    );
    expect(() => reopened.read({ ...scope, owner_id: "other" }, binding.source_id, 1)).toThrow(
      "NOT_FOUND"
    );
    db.sqlite.prepare("DELETE FROM projects WHERE id=?").run("p");
    expect(db.sqlite.prepare("SELECT count(*) n FROM documents_v2_pages").get()?.n).toBe(0);
  });
  it("rejects incorrect original binding and does not invent blank pages", () => {
    expect(() => pages.begin(scope, { ...binding, original_sha256: "0".repeat(64) })).toThrow(
      "CONFLICT"
    );
    pages.begin(scope, binding);
    expect(pages.put(scope, binding, { page: 2, state: "ocr", text: "  " }).state).toBe(
      "unreadable"
    );
    expect(() => pages.put(scope, binding, { page: 5001, state: "blank" })).toThrow("INVALID_FILE");
    expect(() =>
      pages.put(scope, { ...binding, total_pages: 4 }, { page: 3, state: "blank" })
    ).toThrow("CONFLICT");
  });
});
