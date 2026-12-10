import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DocumentJobStore,
  DocumentSourceStore,
  openDatabase,
  runMigrations
} from "../src/index.js";

const scope = { project_id: "p", owner_id: "owner" };
describe("durable documents job queue", () => {
  let db: ReturnType<typeof openDatabase>;
  let jobs: DocumentJobStore;
  let sources: DocumentSourceStore;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    jobs = new DocumentJobStore(db.sqlite);
    sources = new DocumentSourceStore(db.sqlite);
  });
  afterEach(() => db.close());
  function upload(seal = true) {
    const id = randomUUID();
    const data = Buffer.from("%PDF-test");
    const sha256 = createHash("sha256").update(data).digest("hex");
    sources.begin(scope, { id, name: "test.pdf", bytes: data.length, sha256 });
    sources.append(scope, id, 0, data, sha256);
    if (seal) sources.seal(scope, id);
    return id;
  }
  it("deduplicates jobs, limits concurrent claims and does not finish a cancelled job as done", () => {
    const a = upload();
    const b = upload();
    expect(jobs.enqueue(scope, a).status).toBe("queued");
    expect(jobs.enqueue(scope, a).attempt).toBe(0);
    const claim = jobs.claim()!;
    expect(claim.source_id).toBe(a);
    jobs.enqueue(scope, b);
    expect(jobs.claim()).toBeNull();
    expect(jobs.cancel(scope, a).status).toBe("cancelling");
    expect(jobs.cancellationRequested(claim)).toBe(true);
    expect(jobs.finish(claim, "done")).toBe(true);
    expect(jobs.get(scope, a)?.status).toBe("cancelled");
    expect(jobs.cancel(scope, b).status).toBe("cancelled");
    expect(jobs.enqueue(scope, a).attempt).toBe(1);
    const second = jobs.claim()!;
    expect(second.token).not.toBe(claim.token);
    expect(jobs.finish(claim, "done")).toBe(false);
    expect(jobs.finish(second, "done")).toBe(true);
    expect(jobs.get(scope, a)?.attempt).toBe(2);
  });
  it("retains interrupted state across reopen and requires explicit retry after offline recovery", () => {
    const id = upload();
    jobs.enqueue(scope, id);
    const claim = jobs.claim()!;
    const reopened = new DocumentJobStore(db.sqlite);
    expect(reopened.get(scope, id)?.status).toBe("running");
    expect(reopened.claim()).toBeNull();
    expect(reopened.recoverAfterExclusiveRestart()).toBe(1);
    expect(reopened.get(scope, id)).toMatchObject({
      status: "failed",
      error_code: "READER_INTERRUPTED"
    });
    expect(reopened.claim()).toBeNull();
    expect(reopened.finish(claim, "done")).toBe(false);
    reopened.enqueue(scope, id);
    expect(reopened.claim()?.source_id).toBe(id);
    expect(() => reopened.get({ ...scope, owner_id: "other" }, id)).toThrow("NOT_FOUND");
    expect(() => reopened.enqueue(scope, upload(false))).toThrow("CONFLICT");
  });
});
