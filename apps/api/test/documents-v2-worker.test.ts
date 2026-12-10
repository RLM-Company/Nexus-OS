import { createHash, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DocumentJobStore,
  DocumentPageStore,
  DocumentSourceStore,
  openDatabase,
  runMigrations
} from "@cosmora/db";
import { DocumentsV2Worker, UnconfirmedReaderCleanup } from "../src/documents-v2-worker.js";

const scope = { project_id: "p", owner_id: "owner" };
describe("documents worker", () => {
  let db: ReturnType<typeof openDatabase>;
  let jobs: DocumentJobStore;
  let pages: DocumentPageStore;
  let id: string;
  let sha256: string;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES(?,?,?,'ACTIVE','now','now')"
      )
      .run("p", "owner", "Test");
    const sources = new DocumentSourceStore(db.sqlite);
    jobs = new DocumentJobStore(db.sqlite);
    pages = new DocumentPageStore(db.sqlite);
    id = randomUUID();
    const data = Buffer.from("%PDF-test");
    sha256 = createHash("sha256").update(data).digest("hex");
    sources.begin(scope, { id, name: "test.pdf", bytes: data.length, sha256 });
    sources.append(scope, id, 0, data, sha256);
    sources.seal(scope, id);
  });
  afterEach(() => db.close());
  it("fails closed if a reader returns with pending pages, resumes existing page checkpoints", async () => {
    const binding = {
      source_id: id,
      original_sha256: sha256,
      total_pages: 2,
      reader_version: "test"
    };
    const worker = new DocumentsV2Worker(jobs, pages, () => {
      pages.begin(scope, binding);
      pages.put(scope, binding, { page: 1, state: "text", text: "one" });
      return Promise.resolve();
    });
    worker.enqueue(scope, id);
    await worker.runNext();
    expect(worker.get(scope, id)?.status).toBe("failed");
    const retry = new DocumentsV2Worker(jobs, pages, () => {
      pages.put(scope, binding, { page: 2, state: "unreadable" });
      return Promise.resolve();
    });
    retry.enqueue(scope, id);
    await retry.runNext();
    expect(retry.get(scope, id)?.status).toBe("done");
    expect(pages.coverage(scope, id).pages.map((p) => p.state)).toEqual(["indexed", "unreadable"]);
  });
  it("drains reader cancellation before releasing the active job", async () => {
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const worker = new DocumentsV2Worker(
      jobs,
      pages,
      (_claim, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(Error("cancelled")), { once: true });
          entered();
        })
    );
    worker.enqueue(scope, id);
    const running = worker.runNext();
    await ready;
    expect(worker.cancel(scope, id).status).toBe("cancelling");
    await worker.quiesce(scope.owner_id);
    await running;
    expect(worker.get(scope, id)?.status).toBe("cancelled");
  });
  it("retains the claim and refuses privacy drain when reader cleanup is unconfirmed", async () => {
    const worker = new DocumentsV2Worker(jobs, pages, () =>
      Promise.reject(new UnconfirmedReaderCleanup())
    );
    worker.enqueue(scope, id);
    await worker.runNext();
    expect(worker.get(scope, id)?.status).toBe("running");
    await expect(worker.quiesce(scope.owner_id)).rejects.toThrow("READER_CLEANUP_UNCONFIRMED");
    expect(jobs.claim()).toBeNull();
  });
});
