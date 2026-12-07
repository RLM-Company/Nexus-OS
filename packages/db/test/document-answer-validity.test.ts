import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DocumentAnswerStore,
  DocumentLibraryStore,
  ProjectStore,
  openDatabase,
  runMigrations
} from "../src/index.js";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function fixture() {
  const database = openDatabase(":memory:");
  await runMigrations(database);
  const projects = new ProjectStore(database.sqlite);
  const projectId = projects.createProject("Знания", "validity-project", "owner-a").project.id;
  const library = new DocumentLibraryStore(database.sqlite);
  const answers = new DocumentAnswerStore(database.sqlite);
  const initial = Buffer.from("Факт: бюджет 42000\nРешение: выбрать А", "utf8");
  const staged = library.stage(projectId, "owner-a", "договор.txt", initial);
  const chunk = {
    ordinal: 0,
    page: null as number | null,
    line_start: 1,
    line_end: 2,
    content: initial.toString("utf8")
  };
  library.complete(projectId, "owner-a", staged.id, [{ page: null, text: chunk.content }], [chunk]);
  const meta = library.get(projectId, "owner-a", staged.id)!;
  const hit = library.search(projectId, "owner-a", ["бюджет"], [staged.id])[0]!;
  return { database, projectId, library, answers, staged, chunk, initial, meta, hit };
}

const source = (
  fileId: string,
  chunkId: number,
  metaUpdatedAt: string,
  content: string,
  digest: string
) => ({
  ref: "S1",
  chunk_id: chunkId,
  file_id: fileId,
  name: "договор.txt",
  page: null,
  line_start: 1,
  line_end: 2,
  content,
  file_version: metaUpdatedAt,
  file_sha256: digest
});

describe("saved answer validity at read time", () => {
  it("does not certify a legacy answer without source versions or hashes", async () => {
    const f = await fixture();
    try {
      const { file_version, file_sha256, ...legacy } = source(
        f.staged.id,
        f.hit.chunk_id,
        f.meta.updated_at,
        f.chunk.content,
        sha(f.initial)
      );
      void file_version;
      void file_sha256;
      const answer = f.answers.create(f.projectId, "owner-a", "бюджет?", [f.staged.id], [legacy]);
      expect(f.answers.validity(answer)).toMatchObject({ valid: false, stale: false });
    } finally {
      f.database.close();
    }
  });

  it("is valid while the source file and its bytes are unchanged", async () => {
    const f = await fixture();
    try {
      const answer = f.answers.create(
        f.projectId,
        "owner-a",
        "бюджет?",
        [f.staged.id],
        [source(f.staged.id, f.hit.chunk_id, f.meta.updated_at, f.chunk.content, sha(f.initial))]
      );
      const validity = f.answers.validity(answer);
      expect(validity).toEqual({
        valid: true,
        stale: false,
        changed_file_ids: [],
        deleted_file_ids: [],
        excluded_file_ids: []
      });
    } finally {
      f.database.close();
    }
  });

  it("reports stale with changed_file_ids after a re-index with new bytes", async () => {
    const f = await fixture();
    try {
      const answer = f.answers.create(
        f.projectId,
        "owner-a",
        "бюджет?",
        [f.staged.id],
        [source(f.staged.id, f.hit.chunk_id, f.meta.updated_at, f.chunk.content, sha(f.initial))]
      );
      // Simulate source correction: re-stage a fresh file id is not needed;
      // update the stored original + updated_at the way a corrected upload does.
      const changed = Buffer.from("Факт: бюджет 50000\nРешение: выбрать Б", "utf8");
      f.database.sqlite
        .prepare("UPDATE document_library_files SET original=?, bytes=?, updated_at=? WHERE id=?")
        .run(changed, changed.length, new Date(Date.now() + 60_000).toISOString(), f.staged.id);
      const validity = f.answers.validity(answer);
      expect(validity.valid).toBe(false);
      expect(validity.stale).toBe(true);
      expect(validity.changed_file_ids).toContain(f.staged.id);
      expect(validity.deleted_file_ids).toEqual([]);
      // The answer text itself is preserved as history.
      expect(f.answers.get(f.projectId, "owner-a", answer.id)?.sources[0]?.content).toContain(
        "42000"
      );
    } finally {
      f.database.close();
    }
  });

  it("reports deleted_file_ids after the source is removed", async () => {
    const f = await fixture();
    try {
      const answer = f.answers.create(
        f.projectId,
        "owner-a",
        "бюджет?",
        [f.staged.id],
        [source(f.staged.id, f.hit.chunk_id, f.meta.updated_at, f.chunk.content, sha(f.initial))]
      );
      f.library.remove(f.projectId, "owner-a", f.staged.id);
      const validity = f.answers.validity(answer);
      expect(validity.stale).toBe(true);
      expect(validity.deleted_file_ids).toContain(f.staged.id);
    } finally {
      f.database.close();
    }
  });

  it("reports excluded_file_ids for a revoked source", async () => {
    const f = await fixture();
    try {
      const answer = f.answers.create(
        f.projectId,
        "owner-a",
        "бюджет?",
        [f.staged.id],
        [source(f.staged.id, f.hit.chunk_id, f.meta.updated_at, f.chunk.content, sha(f.initial))]
      );
      const validity = f.answers.validity(answer, [f.staged.id]);
      expect(validity.stale).toBe(true);
      expect(validity.excluded_file_ids).toContain(f.staged.id);
      expect(validity.changed_file_ids).toEqual([]);
    } finally {
      f.database.close();
    }
  });

  it("keeps owners' evidence isolated", async () => {
    const f = await fixture();
    try {
      const answer = f.answers.create(
        f.projectId,
        "owner-a",
        "бюджет?",
        [f.staged.id],
        [source(f.staged.id, f.hit.chunk_id, f.meta.updated_at, f.chunk.content, sha(f.initial))]
      );
      expect(f.answers.get(f.projectId, "owner-b", answer.id)).toBeNull();
      expect(() => f.answers.validity({ ...answer, owner_id: "owner-b" })).not.toThrow();
      expect(f.answers.validity({ ...answer, owner_id: "owner-b" }).deleted_file_ids).toContain(
        f.staged.id
      );
    } finally {
      f.database.close();
    }
  });
});
