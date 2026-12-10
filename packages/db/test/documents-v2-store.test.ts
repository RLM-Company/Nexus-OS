import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations, DocumentsV2Store } from "../src/index.js";
import type { DocumentsV2 } from "@cosmora/contracts";

const scope = { project_id: "p", owner_id: "owner" };
const input: Omit<DocumentsV2, "id" | "revision"> = {
  format: "kosmora.document.v2",
  title: "Test",
  page_layout: {
    width_mm: 210,
    height_mm: 297,
    margin_top_mm: 20,
    margin_bottom_mm: 20,
    margin_left_mm: 20,
    margin_right_mm: 20
  },
  default_style: {
    font_family: "Times New Roman",
    font_pt: 14,
    line_spacing: 1.5,
    first_line_mm: 12.5,
    alignment: "justify"
  },
  formatting_locked: false,
  styles: [],
  blocks: [{ id: "p1", kind: "paragraph", text: "One" }],
  citations: []
};
describe("documents v2 durable storage", () => {
  let db: ReturnType<typeof openDatabase>;
  let store: DocumentsV2Store;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    store = new DocumentsV2Store(db.sqlite);
  });
  afterEach(() => db.close());
  it("keeps revisions immutable and restores as a new version", () => {
    const first = store.create(scope, input);
    expect(store.save(scope, first.id, 1, { ...input, title: "Two" }).revision).toBe(2);
    expect(() => store.save(scope, first.id, 1, input)).toThrow("CONFLICT");
    expect(store.get(scope, first.id, 1).title).toBe("Test");
    expect(store.restore(scope, first.id, 2, 1)).toMatchObject({ title: "Test", revision: 3 });
    expect(store.history(scope, first.id).map((r) => r.revision)).toEqual([3, 2, 1]);
    expect(() =>
      db.sqlite.prepare("UPDATE documents_v2_revisions SET content_json='{}'").run()
    ).toThrow("IMMUTABLE_DOCUMENT_REVISION");
    expect(() => store.get({ ...scope, owner_id: "other" }, first.id)).toThrow("NOT_FOUND");
    expect(() => store.create(scope, { ...input, title: "" })).toThrow("INVALID_DOCUMENT");
  });
  it("reopens checkpoints idempotently and rejects different inputs or outputs", () => {
    const key = {
      run_id: "run",
      source_id: "book",
      source_revision: 1,
      ordinal: 4999,
      input_sha256: "a".repeat(64)
    };
    store.writeCheckpoint(scope, key, { verified: false });
    const reopened = new DocumentsV2Store(db.sqlite);
    expect(reopened.readCheckpoint(scope, key)?.result_json).toBe('{"verified":false}');
    reopened.writeCheckpoint(scope, key, { verified: false });
    expect(() => reopened.writeCheckpoint(scope, key, { verified: true })).toThrow("CONFLICT");
    expect(() => reopened.readCheckpoint(scope, { ...key, input_sha256: "b".repeat(64) })).toThrow(
      "CONFLICT"
    );
    expect(reopened.readCheckpoint(scope, { ...key, source_revision: 2 })).toBeNull();
    expect(() => reopened.readCheckpoint({ ...scope, owner_id: "other" }, key)).toThrow(
      "NOT_FOUND"
    );
    db.sqlite.prepare("DELETE FROM projects WHERE id=?").run(scope.project_id);
    expect(db.sqlite.prepare("SELECT count(*) n FROM documents_v2_checkpoints").get()?.n).toBe(0);
  });
});
