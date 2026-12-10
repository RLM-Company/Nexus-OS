import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DocumentPageStore, DocumentSourceStore, openDatabase, runMigrations } from "@cosmora/db";
import {
  extractWithLocalReader,
  type LocalReaderConfig
} from "../src/documents-v2-local-reader.js";

const scope = { project_id: "p", owner_id: "owner" };
const config: LocalReaderConfig = {
  version: "fixture-v1",
  binaries: {
    pdfinfo: "/usr/bin/pdfinfo",
    pdftotext: "/usr/bin/pdftotext",
    pdftoppm: "/usr/bin/pdftoppm",
    tesseract: "/usr/bin/tesseract"
  }
};
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");

describe("documents v2 local reader boundary", () => {
  let db: ReturnType<typeof openDatabase>;
  let sources: DocumentSourceStore;
  let pages: DocumentPageStore;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    sources = new DocumentSourceStore(db.sqlite);
    pages = new DocumentPageStore(db.sqlite);
  });
  afterEach(() => db.close());
  function upload(name: string, data: Buffer) {
    const id = randomUUID();
    sources.begin(scope, { id, name, bytes: data.length, sha256: hash(data) });
    sources.append(scope, id, 0, data, hash(data));
    sources.seal(scope, id);
    return id;
  }
  it("extracts exact UTF-8 bytes without losing BOM, CRLF or trailing spaces, and resumes", async () => {
    const text = "\ufeffПривет\r\nworld 😀 ";
    const id = upload("source.txt", Buffer.from(text));
    const first = await extractWithLocalReader(sources, pages, scope, id, config);
    expect(first.unit).toBe("logical_text");
    expect(first.coverage.pages).toEqual([{ page: 1, state: "indexed" }]);
    expect(pages.read(scope, id, 1)?.text).toBe(text);
    const second = await extractWithLocalReader(sources, pages, scope, id, config);
    expect(second.coverage).toEqual(first.coverage);
    await expect(
      extractWithLocalReader(sources, pages, scope, id, { ...config, version: "new" })
    ).rejects.toThrow("CONFLICT");
  });
  it("preserves CSV as text, denies cross-owner and aborts before extraction", async () => {
    const id = upload("source.csv", Buffer.from('name,amount\r\n"one, two",10\r\n'));
    const controller = new AbortController();
    controller.abort();
    await expect(
      extractWithLocalReader(sources, pages, scope, id, config, controller.signal)
    ).rejects.toThrow();
    await expect(
      extractWithLocalReader(sources, pages, { ...scope, owner_id: "other" }, id, config)
    ).rejects.toThrow("NOT_FOUND");
    await extractWithLocalReader(sources, pages, scope, id, config);
    expect(pages.read(scope, id, 1)?.text).toBe('name,amount\r\n"one, two",10\r\n');
  });
  it("rejects malformed PDF without declaring pages indexed", async () => {
    const id = upload("broken.pdf", Buffer.from("%PDF-invalid"));
    await expect(
      extractWithLocalReader(sources, pages, scope, id, {
        ...config,
        binaries: { ...config.binaries, pdfinfo: "relative-untrusted" }
      })
    ).rejects.toThrow("READER_EXECUTABLE_INVALID");
    expect(() => pages.get(scope, id)).toThrow("NOT_FOUND");
  });
});
