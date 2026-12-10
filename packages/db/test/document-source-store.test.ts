import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openDatabase,
  runMigrations,
  DocumentSourceStore,
  DOCUMENT_SOURCE_LIMITS
} from "../src/index.js";

const scope = { project_id: "p", owner_id: "owner" };
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const input = (data: Uint8Array, name = "source.txt") => ({
  id: randomUUID(),
  name,
  bytes: data.byteLength,
  sha256: hash(data)
});
describe("documents v2 original upload storage", () => {
  let db: ReturnType<typeof openDatabase>;
  let store: DocumentSourceStore;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    store = new DocumentSourceStore(db.sqlite);
  });
  afterEach(() => db.close());

  it("resumes fixed chunks, preserves UTF-8 crossing chunk boundaries and seals exactly once", () => {
    const data = Buffer.concat([
      Buffer.alloc(DOCUMENT_SOURCE_LIMITS.chunkBytes - 1, 65),
      Buffer.from("Я!")
    ]);
    const file = input(data);
    const a = data.subarray(0, DOCUMENT_SOURCE_LIMITS.chunkBytes);
    const b = data.subarray(DOCUMENT_SOURCE_LIMITS.chunkBytes);
    store.begin(scope, file);
    expect(() => store.append(scope, file.id, a.length, b, hash(b))).toThrow("CONFLICT");
    expect(store.append(scope, file.id, 0, a, hash(a)).received).toBe(a.length);
    const reopened = new DocumentSourceStore(db.sqlite);
    expect(reopened.begin(scope, file).received).toBe(a.length);
    expect(reopened.append(scope, file.id, 0, a, hash(a)).received).toBe(a.length);
    expect(() => reopened.seal(scope, file.id)).toThrow("CONFLICT");
    expect(() => [...reopened.original(scope, file.id)]).toThrow("CONFLICT");
    reopened.append(scope, file.id, a.length, b, hash(b));
    expect(reopened.seal(scope, file.id).sealed).toBe(1);
    expect(reopened.seal(scope, file.id).sealed).toBe(1);
    expect(Buffer.concat([...reopened.original(scope, file.id)]).equals(data)).toBe(true);
    expect(() => reopened.cancel(scope, file.id)).toThrow("CONFLICT");
    expect(() => db.sqlite.prepare("UPDATE documents_v2_sources SET name='changed'").run()).toThrow(
      "IMMUTABLE_SOURCE"
    );
    expect(() =>
      db.sqlite.prepare("UPDATE documents_v2_source_chunks SET data=x'00'").run()
    ).toThrow("IMMUTABLE_SOURCE_CHUNK");
  });

  it("rejects foreign owners, inconsistent retries, invalid magic and full-file hash mismatch", () => {
    const data = Buffer.from("not pdf");
    const file = input(data, "source.pdf");
    store.begin(scope, file);
    expect(() => store.get({ ...scope, owner_id: "other" }, file.id)).toThrow("NOT_FOUND");
    expect(() => store.append(scope, file.id, 0, data, "0".repeat(64))).toThrow("INVALID_FILE");
    store.append(scope, file.id, 0, data, hash(data));
    const different = Buffer.from("bad pdf");
    expect(() => store.append(scope, file.id, 0, different, hash(different))).toThrow("CONFLICT");
    expect(() => store.seal(scope, file.id)).toThrow("INVALID_FILE");
    store.cancel(scope, file.id);
    const wrong = { ...input(data), sha256: "0".repeat(64) };
    store.begin(scope, wrong);
    store.append(scope, wrong.id, 0, data, hash(data));
    expect(() => store.seal(scope, wrong.id)).toThrow("INVALID_FILE");
    expect(store.get(scope, wrong.id).sealed).toBe(0);
    db.sqlite.prepare("DELETE FROM projects WHERE id=?").run(scope.project_id);
    expect(db.sqlite.prepare("SELECT count(*) n FROM documents_v2_source_chunks").get()?.n).toBe(0);
  });

  it("reserves declared upload quota even for unstarted chunks and releases cancelled sessions", () => {
    const large = { ...input(Buffer.from("a")), bytes: DOCUMENT_SOURCE_LIMITS.fileBytes };
    store.begin(scope, large);
    store.begin(scope, { ...large, id: randomUUID() });
    expect(() => store.begin(scope, { ...large, id: randomUUID() })).toThrow("LIMIT");
    store.cancel(scope, large.id);
    expect(store.begin(scope, { ...large, id: randomUUID() }).received).toBe(0);
  });
});
