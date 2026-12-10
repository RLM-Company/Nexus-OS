import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DocumentTemplateStore,
  DocumentSourceStore,
  openDatabase,
  runMigrations
} from "../src/index.js";
import type { DocumentTemplateInput } from "@cosmora/contracts";

const scope = { project_id: "p", owner_id: "owner" };
const input: DocumentTemplateInput = {
  name: "Мой шаблон",
  description: "Оформление",
  category: "academic",
  page_layout: {
    width_mm: 210,
    height_mm: 297,
    margin_top_mm: 20,
    margin_bottom_mm: 20,
    margin_left_mm: 30,
    margin_right_mm: 15
  },
  default_style: {
    font_family: "Times New Roman",
    font_pt: 14,
    line_spacing: 1.5,
    first_line_mm: 12.5,
    alignment: "justify"
  },
  sections: [{ id: "intro", heading: "Введение" }],
  references: []
};
describe("custom document templates", () => {
  let db: ReturnType<typeof openDatabase>;
  let store: DocumentTemplateStore;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    store = new DocumentTemplateStore(db.sqlite);
  });
  afterEach(() => db.close());
  it("keeps revisions immutable and scoped", () => {
    const first = store.save(scope, input);
    const second = store.save(scope, { ...input, name: "Новый" }, { id: first.id, revision: 1 });
    expect(second.revision).toBe(2);
    expect(store.get(scope, first.id, 1)).toEqual(first);
    expect(store.list(scope)).toEqual([second]);
    expect(() => store.save(scope, input, { id: first.id, revision: 1 })).toThrow("CONFLICT");
    expect(() => store.get({ ...scope, owner_id: "other" }, first.id)).toThrow("NOT_FOUND");
  });
  it("binds only sealed original references with matching hashes", () => {
    const sources = new DocumentSourceStore(db.sqlite);
    const id = randomUUID();
    const data = Buffer.from("%PDF-test");
    const sha256 = createHash("sha256").update(data).digest("hex");
    sources.begin(scope, { id, name: "sample.pdf", bytes: data.length, sha256 });
    const template = { ...input, references: [{ source_id: id, sha256 }] };
    expect(() => store.save(scope, template)).toThrow("CONFLICT");
    sources.append(scope, id, 0, data, sha256);
    sources.seal(scope, id);
    expect(store.save(scope, template).references).toEqual(template.references);
    expect(() =>
      store.save(scope, { ...input, references: [{ source_id: id, sha256: "0".repeat(64) }] })
    ).toThrow("CONFLICT");
    expect(() =>
      store.save(scope, { ...input, sections: [input.sections[0]!, input.sections[0]!] })
    ).toThrow("INVALID_FILE");
  });
});
