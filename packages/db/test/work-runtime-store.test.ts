import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateManagerWork, ProjectMemoryInput } from "@cosmora/contracts";
import { describe, expect, it, vi } from "vitest";
import { ManagerWorkStore, openDatabase, ProjectStore, runMigrations } from "../src/index.js";

const request: CreateManagerWork = {
  client_request_id: "first",
  goal: "Create document",
  worker_role: "analyst",
  max_model_requests: 3,
  max_input_tokens: 32000,
  max_output_tokens: 6000
};
const memory: ProjectMemoryInput = {
  title: "Требование",
  content: "Русский язык",
  pinned: false,
  source: { kind: "owner", reference: "Владелец" }
};
async function setup(path = ":memory:") {
  const db = openDatabase(path);
  await runMigrations(db);
  const projects = new ProjectStore(db.sqlite);
  const a = projects.createProject("A", "a", "owner-a").project;
  const b = projects.createProject("B", "b", "owner-a").project;
  const c = projects.createProject("C", "c", "owner-b").project;
  return { db, a, b, c, store: new ManagerWorkStore(db.sqlite) };
}

describe("project memory and durable work records", () => {
  it.each([
    "body",
    "bytes",
    "hash",
    "project",
    "unpublished",
    "missing",
    "published-copy"
  ] as const)(
    "refuses a modern single-file download with %s damage without changing stored evidence",
    async (damage) => {
      const f = await setup();
      try {
        let work = f.store.claim(f.store.create(f.a.id, "owner-a", "owner-a", request)!)!;
        work.stage = "publish";
        work.draft = { files: [{ name: "result.md", content: "Точный результат 🚀" }] };
        work = f.store.save(work);
        f.store.publish(work.id, "owner-a", work.draft!);
        work = f.store.save({ ...work, status: "completed", stage: "done" });
        const artifact = f.store.runtime.artifacts(f.a.id, "owner-a", work.id)[0]!;
        expect(f.store.file(work.id, "owner-a", "result.md")).toBe("Точный результат 🚀");
        if (damage === "body")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET content='corrupt' WHERE id=?")
            .run(artifact.id);
        if (damage === "bytes")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET bytes=bytes+1 WHERE id=?")
            .run(artifact.id);
        if (damage === "hash")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET sha256=? WHERE id=?")
            .run("0".repeat(64), artifact.id);
        if (damage === "project")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET project_id=? WHERE id=?")
            .run(f.b.id, artifact.id);
        if (damage === "unpublished")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET published=0 WHERE id=?")
            .run(artifact.id);
        if (damage === "missing")
          f.db.sqlite.prepare("DELETE FROM work_artifact_versions WHERE id=?").run(artifact.id);
        if (damage === "published-copy")
          f.db.sqlite
            .prepare("UPDATE manager_work_files SET content='corrupt' WHERE execution_id=?")
            .run(work.id);
        const evidence = f.db.sqlite
          .prepare("SELECT * FROM work_artifact_versions WHERE work_id=?")
          .all(work.id);
        expect(() => f.store.file(work.id, "owner-a", "result.md")).toThrow(
          "ARTIFACT_INTEGRITY_MISMATCH"
        );
        const readback = f.store.runtime.verifiedArtifact(f.a.id, "owner-a", artifact.id);
        if (damage === "published-copy") expect(readback?.content).toBe("Точный результат 🚀");
        else expect(readback).toBeNull();
        expect(f.store.runtime.verifiedArtifact(f.b.id, "owner-a", artifact.id)).toBeNull();
        expect(f.store.file(work.id, "owner-b", "result.md")).toBeNull();
        expect(
          f.db.sqlite.prepare("SELECT * FROM work_artifact_versions WHERE work_id=?").all(work.id)
        ).toEqual(evidence);
        expect(f.store.get(work.id, "owner-a")).toEqual(work);
      } finally {
        f.db.close();
      }
    }
  );
  it.each(["work-fence", "quiescing", "paused", "cancelled", "unbound"] as const)(
    "does not let 50 %s entries hide a runnable task beyond the queue window",
    async (block) => {
      const f = await setup();
      try {
        const graph =
          block === "unbound"
            ? f.store.dag.create(f.a.id, "owner-a", "owner-a", {
                client_request_id: "unbound-plan",
                title: "Unbound plan",
                nodes: [{ id: "step", title: "Step", goal: "Create result.md", depends_on: [] }]
              })
            : null;
        for (let i = 0; i < 50; i++) {
          f.store.create(
            f.a.id,
            "owner-a",
            "owner-a",
            { ...request, client_request_id: `blocked-${i}` },
            false,
            graph ? { graph_id: graph.id, node_id: "step", attempt: 1, bound: false } : undefined
          );
        }
        const ready = f.store.create(f.c.id, "owner-b", "owner-b", request)!;
        if (block === "work-fence")
          f.db.sqlite
            .prepare("INSERT INTO work_owner_fences(owner_id,epoch,fenced) VALUES (?,1,1)")
            .run("owner-a");
        if (block === "quiescing")
          f.db.sqlite
            .prepare(
              `INSERT INTO kosmora_owner_data_lifecycle
          (owner_id,state,epoch,operation_id,started_at,updated_at) VALUES (?,'quiescing',1,'queue-test',datetime('now'),datetime('now'))`
            )
            .run("owner-a");
        if (block === "paused" || block === "cancelled")
          f.store.dag.setProjectMode(f.a.id, "owner-a", block);
        const snapshot = () =>
          f.db.sqlite.prepare("SELECT state_json FROM manager_work ORDER BY rowid").all();
        const before = snapshot();
        expect(f.store.pending().map((w) => w.id)).toEqual([ready.id]);
        expect(f.store.pending().map((w) => w.id)).toEqual([ready.id]);
        expect(snapshot()).toEqual(before);
      } finally {
        f.db.close();
      }
    }
  );
  it("preserves the 50-item bound, queue order and the bounded running slots per project", async () => {
    const f = await setup();
    try {
      for (const project of [f.a, f.b]) {
        for (let i = 0; i < 50; i++)
          f.store.create(project.id, "owner-a", "owner-a", {
            ...request,
            client_request_id: `${project.id}-${i}`
          });
      }
      const first = f.store.pending();
      expect(first).toHaveLength(50);
      expect(first.every((w) => w.project_id === f.a.id)).toBe(true);
      expect(first.map((w) => w.request.client_request_id)).toEqual(
        Array.from({ length: 50 }, (_, i) => `${f.a.id}-${i}`)
      );
      expect(f.store.claim(first[0]!)?.status).toBe("running");
      const second = f.store.pending();
      expect(second).toHaveLength(50);
      expect(second[0]!.project_id).toBe(f.a.id);
      expect(f.store.claim(second[0]!)?.status).toBe("running");
      const next = f.store.pending();
      expect(next).toHaveLength(50);
      expect(next.every((w) => w.project_id === f.b.id)).toBe(true);
    } finally {
      f.db.close();
    }
  });
  it.each(["work-fence", "quiescing", "deleting", "deleted", "error"] as const)(
    "leaves %s owner records untouched while recovering another owner",
    async (fence) => {
      const f = await setup();
      try {
        let protectedWork = f.store.claim(f.store.create(f.a.id, "owner-a", "owner-a", request)!)!;
        protectedWork.stage = "publish";
        protectedWork.draft = {
          files: [{ name: "private.md", content: "Private committed bytes" }]
        };
        protectedWork = f.store.save(protectedWork);
        f.store.publish(protectedWork.id, "owner-a", protectedWork.draft!);
        const healthy = f.store.claim(f.store.create(f.c.id, "owner-b", "owner-b", request)!)!;
        const protectedState = f.store.get(protectedWork.id, "owner-a");
        const checkpoints = f.store.runtime.checkpoints(f.a.id, "owner-a", protectedWork.id);
        const artifacts = f.store.runtime.artifacts(f.a.id, "owner-a", protectedWork.id);
        if (fence === "work-fence") {
          f.db.sqlite
            .prepare("INSERT INTO work_owner_fences(owner_id,epoch,fenced) VALUES (?,1,1)")
            .run("owner-a");
        } else {
          f.db.sqlite
            .prepare(
              `INSERT INTO kosmora_owner_data_lifecycle
            (owner_id,state,epoch,operation_id,started_at,updated_at) VALUES (?,?,1,'privacy-test',datetime('now'),datetime('now'))`
            )
            .run("owner-a", fence);
        }
        const reopenedStore = new ManagerWorkStore(f.db.sqlite);
        expect(reopenedStore.recover()).toBe(1);
        expect(reopenedStore.get(protectedWork.id, "owner-a")).toEqual(protectedState);
        expect(reopenedStore.runtime.checkpoints(f.a.id, "owner-a", protectedWork.id)).toEqual(
          checkpoints
        );
        expect(reopenedStore.runtime.artifacts(f.a.id, "owner-a", protectedWork.id)).toEqual(
          artifacts
        );
        expect(reopenedStore.get(healthy.id, "owner-b")).toMatchObject({
          status: "paused",
          inflight_run_id: null
        });
        expect(reopenedStore.ownerWritable("owner-a")).toBe(false);
        expect(reopenedStore.recover()).toBe(0);
      } finally {
        f.db.close();
      }
    }
  );
  it("finishes a committed multi-file publication after reopening SQLite without recreating versions", async () => {
    const directory = mkdtempSync(join(tmpdir(), "koswork-publication-recovery-"));
    const path = join(directory, "state.db");
    const f = await setup(path);
    let reopened: ReturnType<typeof openDatabase> | undefined;
    let closed = false;
    try {
      let work = f.store.claim(f.store.create(f.a.id, "owner-a", "owner-a", request)!)!;
      work.stage = "publish";
      work.draft = {
        files: [
          { name: "report.md", content: "Русский отчёт 🚀" },
          { name: "data.csv", content: "name,value\nfirst,42\n" }
        ]
      };
      work = f.store.save(work);
      f.store.publish(work.id, "owner-a", work.draft!);
      const published = f.store.runtime.artifacts(f.a.id, "owner-a", work.id);
      const checkpoints = f.store.runtime.checkpoints(f.a.id, "owner-a", work.id).length;
      f.db.close();
      closed = true;
      reopened = openDatabase(path);
      const store = new ManagerWorkStore(reopened.sqlite);
      expect(store.recover()).toBe(1);
      expect(store.get(work.id, "owner-a")).toMatchObject({
        status: "completed",
        stage: "done",
        inflight_run_id: null,
        error_code: null
      });
      expect(store.file(work.id, "owner-a", "report.md")).toBe("Русский отчёт 🚀");
      expect(store.runtime.artifacts(f.a.id, "owner-a", work.id)).toEqual(published);
      expect(store.runtime.checkpoints(f.a.id, "owner-a", work.id)).toHaveLength(checkpoints + 1);
      expect(store.recover()).toBe(0);
      expect(store.pending()).toEqual([]);
    } finally {
      if (!closed) f.db.close();
      reopened?.close();
      rmSync(directory, { recursive: true });
    }
  });
  it("does not overwrite a concurrent stop or advance and continues recovering untouched work", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kosmora-work-recovery-race-"));
    const path = join(directory, "work.sqlite");
    const f = await setup(path);
    const other = openDatabase(path);
    try {
      const store = new ManagerWorkStore(other.sqlite);
      const running = (project: string, owner: string, id: string) =>
        f.store.claim(
          f.store.create(project, owner, owner, { ...request, client_request_id: id })!
        )!;
      const stopped = running(f.a.id, "owner-a", "stop-race");
      const advanced = running(f.b.id, "owner-a", "advance-race");
      const untouched = running(f.c.id, "owner-b", "untouched");
      const actualPrepare = f.db.sqlite.prepare.bind(f.db.sqlite);
      let snapshotRead = false;
      const spy = vi.spyOn(f.db.sqlite, "prepare").mockImplementation((sql) => {
        const statement = actualPrepare(sql);
        if (
          !snapshotRead &&
          sql.includes("FROM manager_work WHERE json_extract(state_json, '$.status') = 'running'")
        ) {
          const all = statement.all.bind(statement);
          vi.spyOn(statement, "all").mockImplementation(() => {
            const snapshot = all();
            snapshotRead = true;
            store.save({ ...stopped, status: "cancelled" });
            store.save({ ...advanced, inflight_run_id: "advanced-after-snapshot" });
            return snapshot;
          });
        }
        return statement;
      });
      try {
        expect(f.store.recover()).toBe(1);
      } finally {
        spy.mockRestore();
      }
      expect(snapshotRead).toBe(true);
      expect(f.store.get(stopped.id, "owner-a")).toMatchObject({
        status: "cancelled",
        version: stopped.version + 1
      });
      expect(f.store.get(advanced.id, "owner-a")).toMatchObject({
        status: "running",
        inflight_run_id: "advanced-after-snapshot",
        version: advanced.version + 1
      });
      expect(f.store.get(untouched.id, "owner-b")).toMatchObject({
        status: "paused",
        version: untouched.version + 1
      });
      expect(f.store.pending()).toEqual([]);
    } finally {
      other.close();
      f.db.close();
      rmSync(directory, { recursive: true });
    }
  });

  it.each(["bytes", "hash", "content", "project", "unpublished", "missing"] as const)(
    "does not finish a crashed publication with %s damage or block another valid recovery",
    async (damage) => {
      const f = await setup();
      try {
        const publish = (project: string, key: string) => {
          let work = f.store.claim(
            f.store.create(project, "owner-a", "owner-a", { ...request, client_request_id: key })!
          )!;
          work.stage = "publish";
          work.draft = { files: [{ name: "report.md", content: "Русский отчёт 🚀" }] };
          work = f.store.save(work);
          f.store.publish(work.id, "owner-a", work.draft!);
          return work;
        };
        const broken = publish(f.a.id, "broken");
        const healthy = publish(f.b.id, "healthy");
        const artifact = f.store.runtime.artifacts(f.a.id, "owner-a", broken.id)[0]!;
        if (damage === "bytes")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET bytes=bytes+1 WHERE id=?")
            .run(artifact.id);
        if (damage === "hash")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET sha256=? WHERE id=?")
            .run("0".repeat(64), artifact.id);
        if (damage === "content")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET content='corrupt' WHERE id=?")
            .run(artifact.id);
        if (damage === "project")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET project_id=? WHERE id=?")
            .run(f.c.id, artifact.id);
        if (damage === "unpublished")
          f.db.sqlite
            .prepare("UPDATE work_artifact_versions SET published=0 WHERE id=?")
            .run(artifact.id);
        if (damage === "missing")
          f.db.sqlite.prepare("DELETE FROM work_artifact_versions WHERE id=?").run(artifact.id);
        const readArtifacts = () =>
          f.db.sqlite
            .prepare("SELECT * FROM work_artifact_versions WHERE work_id=?")
            .all(broken.id);
        const evidence = readArtifacts();
        expect(f.store.recover()).toBe(2);
        expect(f.store.get(broken.id, "owner-a")).toMatchObject({
          status: "failed",
          error_code: "RECOVERY_REQUIRED",
          draft: broken.draft
        });
        expect(f.store.get(healthy.id, "owner-a")).toMatchObject({
          status: "completed",
          stage: "done"
        });
        expect(f.store.file(broken.id, "owner-a", "report.md")).toBeNull();
        expect(f.store.file(healthy.id, "owner-a", "report.md")).toBe("Русский отчёт 🚀");
        expect(readArtifacts()).toEqual(evidence);
        expect(f.store.pending()).toEqual([]);
        expect(f.store.recover()).toBe(0);
      } finally {
        f.db.close();
      }
    }
  );
  it("isolates two projects with one owner and another owner; rejects stale updates", async () => {
    const f = await setup();
    try {
      const entry = f.store.memory.create(f.a.id, "owner-a", memory)!;
      expect(f.store.memory.list(f.b.id, "owner-a")).toEqual([]);
      expect(f.store.memory.get(f.a.id, "owner-b", entry.id)).toBeNull();
      expect(f.store.memory.update(f.b.id, "owner-a", entry.id, 1, memory)).toBeNull();
      const updated = f.store.memory.update(f.a.id, "owner-a", entry.id, 1, {
        ...memory,
        content: "Новый текст",
        pinned: true
      })!;
      expect(updated.version).toBe(2);
      expect(() => f.store.memory.update(f.a.id, "owner-a", entry.id, 1, memory)).toThrow(
        "STALE_MEMORY"
      );
      expect(() => f.store.memory.control(f.a.id, "owner-a", entry.id, 1, "forget")).toThrow(
        "STALE_MEMORY"
      );
      expect(f.store.memory.list(f.a.id, "owner-a", "новый")).toHaveLength(1);
      expect(f.store.memory.list(f.a.id, "owner-a", "%")).toEqual([]);
    } finally {
      f.db.close();
    }
  });
  it("pins, searches Unicode, snapshots bounded entries and forgets future context", async () => {
    const f = await setup();
    try {
      for (let i = 0; i < 15; i++)
        f.store.memory.create(f.a.id, "owner-a", {
          ...memory,
          title: "entry " + i,
          content: "x".repeat(500)
        });
      const important = f.store.memory.create(f.a.id, "owner-a", {
        ...memory,
        title: "ＡＢＣ",
        pinned: true
      })!;
      expect(f.store.memory.list(f.a.id, "owner-a", "abc")[0]?.id).toBe(important.id);
      const snapshot = f.store.memory.snapshot(f.a.id, "owner-a");
      expect(snapshot.items[0]?.id).toBe(important.id);
      expect(snapshot.items.length).toBeLessThanOrEqual(12);
      expect(snapshot.omitted).toBeGreaterThan(0);
      expect(JSON.stringify(snapshot.items).length).toBeLessThan(8500);
      f.store.memory.control(f.a.id, "owner-a", important.id, 1, "forget");
      expect(
        f.store.memory
          .visibleSnapshot(f.a.id, "owner-a", snapshot)
          .items.some((e) => e.id === important.id)
      ).toBe(false);
      expect(
        f.db.sqlite
          .prepare("SELECT title, content FROM project_memory WHERE id = ?")
          .get(important.id)
      ).toEqual({ title: "", content: "" });
    } finally {
      f.db.close();
    }
  });
  it("claims up to the bounded slots per project across two SQLite connections; another project can run", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kosmora-claim-"));
    const f = await setup(join(directory, "state.db")),
      other = openDatabase(join(directory, "state.db"));
    try {
      const competitor = new ManagerWorkStore(other.sqlite);
      const first = f.store.create(f.a.id, "owner-a", "owner-a", request)!;
      const second = competitor.create(f.a.id, "owner-a", "owner-a", {
        ...request,
        client_request_id: "second"
      })!;
      const third = competitor.create(f.a.id, "owner-a", "owner-a", {
        ...request,
        client_request_id: "third"
      })!;
      const independent = competitor.create(f.b.id, "owner-a", "owner-a", request)!;
      expect(f.store.claim(first)?.status).toBe("running");
      expect(competitor.claim(first)).toBeNull();
      expect(competitor.claim(second)?.status).toBe("running");
      expect(competitor.claim(third)).toBeNull();
      expect(competitor.claim(independent)?.status).toBe("running");
      expect(competitor.pending().some((w) => w.project_id === f.a.id)).toBe(false);
    } finally {
      other.close();
      f.db.close();
      rmSync(directory, { recursive: true });
    }
  });
  it("atomically checkpoints state, immutable drafts and separate artifact versions across works", async () => {
    const f = await setup();
    try {
      let first = f.store.claim(f.store.create(f.a.id, "owner-a", "owner-a", request)!)!;
      first.stage = "publish";
      first.draft = { files: [{ name: "result.md", content: "Первый" }] };
      first = f.store.save(first, "Draft checkpoint");
      const version1 = f.store.runtime.artifacts(f.a.id, "owner-a")[0]!;
      expect(version1).toMatchObject({ version: 1, published: false, bytes: 12 });
      expect(f.store.runtime.artifact(f.a.id, "owner-a", version1.id)).toBeNull();
      const conflict = structuredClone(first);
      conflict.draft!.files[0]!.content = "Mutated";
      expect(() => f.store.save(conflict)).toThrow("IMMUTABLE_ARTIFACT_CONFLICT");
      expect(f.store.get(first.id, "owner-a")?.version).toBe(first.version);
      expect(f.store.runtime.checkpoints(f.a.id, "owner-a", first.id)).toHaveLength(first.version);
      f.store.publish(first.id, "owner-a", first.draft!);
      first.status = "completed";
      first.stage = "done";
      f.store.save(first);
      expect(f.store.runtime.artifact(f.a.id, "owner-a", version1.id)?.content).toBe("Первый");
      let second = f.store.claim(
        f.store.create(f.a.id, "owner-a", "owner-a", { ...request, client_request_id: "second" })!
      )!;
      second.stage = "publish";
      second.draft = { files: [{ name: "result.md", content: "Второй" }] };
      second = f.store.save(second);
      f.store.publish(second.id, "owner-a", second.draft!);
      second.status = "completed";
      second.stage = "done";
      f.store.save(second);
      expect(f.store.runtime.artifacts(f.a.id, "owner-a").map((v) => v.version)).toEqual([2, 1]);
      expect(f.store.runtime.artifacts(f.a.id, "owner-b")).toEqual([]);
      expect(f.store.runtime.artifact(f.b.id, "owner-a", version1.id)).toBeNull();
      expect(f.store.runtime.checkpoints(f.b.id, "owner-a", first.id)).toEqual([]);
      expect(() =>
        f.store.memory.create(f.b.id, "owner-a", {
          ...memory,
          source: { kind: "artifact", reference: version1.id }
        })
      ).toThrow("MEMORY_SOURCE_NOT_FOUND");
    } finally {
      f.db.close();
    }
  });
  it("persists safe boundaries to disk and prevents automatic replay of uncertain operations", async () => {
    const directory = mkdtempSync(join(tmpdir(), "kosmora-reopen-"));
    const f = await setup(join(directory, "state.db"));
    const entry = f.store.memory.create(f.a.id, "owner-a", memory)!;
    const work = f.store.claim(f.store.create(f.a.id, "owner-a", "owner-a", request)!)!;
    work.stage = "draft";
    work.plan = {
      summary: "Plan",
      instructions: "Write file",
      complexity: "simple",
      needs_critic: false,
      requires_external_actions: false
    };
    f.store.save(work);
    f.db.close();
    const reopened = openDatabase(join(directory, "state.db")),
      store = new ManagerWorkStore(reopened.sqlite);
    try {
      expect(store.recover()).toBe(1);
      expect(store.get(work.id, "owner-a")).toMatchObject({
        status: "paused",
        stage: "draft",
        inflight_run_id: null
      });
      expect(store.memory.get(f.a.id, "owner-a", entry.id)?.content).toBe(memory.content);
      let current = store.get(work.id, "owner-a")!;
      current.status = "running";
      current.inflight_run_id = "uncertain-request";
      current = store.save(current);
      store.recover();
      expect(store.get(work.id, "owner-a")).toMatchObject({
        status: "failed",
        error_code: "RECOVERY_REQUIRED"
      });
      expect(store.pending()).toEqual([]);
      expect(store.runtime.checkpoints(f.a.id, "owner-a", work.id)[0]?.restores_permissions).toBe(
        false
      );
    } finally {
      reopened.close();
      rmSync(directory, { recursive: true });
    }
  });
});

describe("J06/J07 bounded read paths", () => {
  it("uses the queue indexes and preserves FIFO and live count through state transitions", async () => {
    const f = await setup();
    try {
      const first = f.store.create(f.a.id, "owner-a", "owner-a", request)!;
      const second = f.store.create(f.a.id, "owner-a", "owner-a", {
        ...request,
        client_request_id: "second"
      })!;
      expect(f.store.pending().map((w) => w.id)).toEqual([first.id, second.id]);
      expect(f.store.liveWorkCount()).toBe(2);
      expect(f.store.claim(first)?.status).toBe("running");
      expect(f.store.pending().map((w) => w.id)).toEqual([second.id]);
      expect(f.store.liveWorkCount()).toBe(2);
      const indexes = f.db.sqlite
        .prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'manager_work_%_idx'")
        .all()
        .map((row) => row.name);
      expect(indexes).toEqual(
        expect.arrayContaining([
          "manager_work_queued_idx",
          "manager_work_running_project_idx",
          "manager_work_live_status_idx"
        ])
      );
      expect(f.db.sqlite.prepare("PRAGMA integrity_check").get()).toMatchObject({
        integrity_check: "ok"
      });
    } finally {
      f.db.close();
    }
  });

  it("returns the same bounded lists, in the same order, only to the project owner", async () => {
    const f = await setup();
    try {
      const older = f.store.create(f.a.id, "owner-a", "owner-a", request)!;
      const newer = f.store.create(f.a.id, "owner-a", "owner-a", {
        ...request,
        client_request_id: "newer"
      })!;
      expect(f.store.list(f.a.id, "owner-a").map((w) => w.id)).toEqual([newer.id, older.id]);
      expect(f.store.list(f.a.id, "owner-b")).toEqual([]);
      const nodes = [{ id: "step", title: "Step", goal: "Result", depends_on: [] }];
      const graphA = f.store.dag.create(f.a.id, "owner-a", "owner-a", {
        client_request_id: "graph-a",
        title: "First",
        nodes
      });
      const graphB = f.store.dag.create(f.a.id, "owner-a", "owner-a", {
        client_request_id: "graph-b",
        title: "Second",
        nodes
      });
      expect(f.store.dag.list(f.a.id, "owner-a").map((g) => g.id)).toEqual([graphB.id, graphA.id]);
      expect(f.store.dag.list(f.a.id, "owner-b")).toEqual([]);
    } finally {
      f.db.close();
    }
  });
});
