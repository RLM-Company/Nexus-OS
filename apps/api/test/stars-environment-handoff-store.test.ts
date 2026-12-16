import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { StarsEnvironmentHandoff } from "@cosmora/core";
import { createHandoffStore } from "../src/stars-environment-handoff-store.js";

const root = mkdtempSync(join(tmpdir(), "stars-handoff-store-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const handoff: StarsEnvironmentHandoff = {
  format: "kosmora.stars-environment-handoff.v1",
  task_id: "task-h1",
  from: "local",
  to: "remote",
  source_lease_id: "lease-pc",
  target_lease_id: "lease-cloud",
  input_versions: { brief: "v1" },
  ready_files: [{ name: "report.txt", sha256: "a".repeat(64), bytes: 10 }],
  unfinished_operations: ["publish"],
  checkpoint: "cp-1",
  external_effects: [{ operation_id: "op-1", status: "verified_not_done" }],
  permission_check: "granted",
  created_at: "2026-12-08T12:00:00.000Z"
};

describe("durable Stars environment handoff store", () => {
  it("is idempotent by exact handoff bytes", () => {
    const store = createHandoffStore(root);
    const first = store.prepare(handoff, handoff.created_at);
    const replay = store.prepare(handoff, handoff.created_at);
    expect(replay).toEqual(first);
    expect(() =>
      store.prepare({ ...handoff, checkpoint: "different" }, handoff.created_at)
    ).toThrow("HANDOFF_CONFLICT");
  });

  it("recovers a transfer interrupted after source cancellation", () => {
    const store = createHandoffStore(join(root, "crash"));
    const fresh = { ...handoff, task_id: "task-crash" };
    store.prepare(fresh, fresh.created_at);
    store.markSourceCancelled("task-crash", "2026-12-08T12:00:01.000Z");
    const recovered = store.recover("task-crash");
    expect(recovered?.state).toBe("source_cancelled");
    expect(recovered?.handoff.checkpoint).toBe("cp-1");
    // A fresh store instance (process restart) sees the same durable state.
    expect(createHandoffStore(join(root, "crash")).recover("task-crash")?.state).toBe(
      "source_cancelled"
    );
  });

  it("activates the target exactly once and remembers the outcome", () => {
    const store = createHandoffStore(join(root, "activate"));
    const fresh = { ...handoff, task_id: "task-activate" };
    store.prepare(fresh, fresh.created_at);
    expect(() => store.activateTarget("task-activate", fresh.created_at)).toThrow(
      "HANDOFF_INVALID_STATE"
    );
    store.markSourceCancelled("task-activate", fresh.created_at);
    expect(store.activateTarget("task-activate", "2026-12-08T12:00:02.000Z").state).toBe(
      "target_active"
    );
    expect(() => store.activateTarget("task-activate", "2026-12-08T12:00:03.000Z")).toThrow(
      "HANDOFF_INVALID_STATE"
    );
    expect(store.recover("task-activate")?.handoff.unfinished_operations).toEqual(["publish"]);
  });

  it("returns null for an unknown task and never fabricates a handoff", () => {
    expect(createHandoffStore(root).recover("missing")).toBeNull();
  });

  it("fences competing writers and refuses corrupt recovery or terminal rollback", () => {
    const dir = join(root, "fenced");
    const store = createHandoffStore(dir);
    const fresh = { ...handoff, task_id: "task-fenced" };
    store.prepare(fresh, fresh.created_at);
    mkdirSync(join(dir, "task-fenced.json.lock"));
    const other = createHandoffStore(dir);
    expect(() => other.markSourceCancelled(fresh.task_id, fresh.created_at)).toThrow(
      "HANDOFF_FENCED"
    );
    expect(() => other.recover(fresh.task_id)).toThrow("HANDOFF_FENCED");
    rmSync(join(dir, "task-fenced.json.lock"), { recursive: true });
    store.markSourceCancelled(fresh.task_id, fresh.created_at);
    store.activateTarget(fresh.task_id, fresh.created_at);
    expect(() => other.markSourceCancelled(fresh.task_id, fresh.created_at)).toThrow(
      "HANDOFF_INVALID_STATE"
    );
    expect(() => other.fail(fresh.task_id, "late failure")).toThrow("HANDOFF_INVALID_STATE");
    writeFileSync(join(dir, "corrupt.json"), "not-json");
    expect(() => other.recover("corrupt")).toThrow();
    expect(() => other.recover("../task-fenced")).toThrow("HANDOFF_INVALID_TASK");
  });
});

it("refuses unverified effects and a denied permission before preparing", () => {
  const store = createHandoffStore(join(root, "denied"));
  expect(() =>
    store.prepare({ ...handoff, permission_check: "denied" }, handoff.created_at)
  ).toThrow("PERMISSION_DENIED");
  expect(() =>
    store.prepare(
      { ...handoff, external_effects: [{ operation_id: "publish", status: "unknown" }] },
      handoff.created_at
    )
  ).toThrow("UNKNOWN_EXTERNAL_EFFECT");
  expect(store.recover(handoff.task_id)).toBeNull();
});
it("does not activate a record copied from another task or changed after interruption", () => {
  const dir = join(root, "revalidate");
  const store = createHandoffStore(dir);
  store.prepare(handoff, handoff.created_at);
  const record = store.markSourceCancelled(handoff.task_id, handoff.created_at);
  writeFileSync(join(dir, "other.json"), JSON.stringify(record));
  expect(() => store.recover("other")).toThrow("HANDOFF_CORRUPT");
  writeFileSync(
    join(dir, handoff.task_id + ".json"),
    JSON.stringify({ ...record, handoff: { ...handoff, permission_check: "denied" } })
  );
  expect(() => store.activateTarget(handoff.task_id, handoff.created_at)).toThrow(
    "HANDOFF_CORRUPT"
  );
});
it("rejects activation timestamps preceding source cancellation", () => {
  const store = createHandoffStore(join(root, "time"));
  store.prepare(handoff, handoff.created_at);
  store.markSourceCancelled(handoff.task_id, "2026-12-08T12:00:10Z");
  expect(() => store.activateTarget(handoff.task_id, handoff.created_at)).toThrow(
    "HANDOFF_INVALID_TIME"
  );
  expect(store.recover(handoff.task_id)?.state).toBe("source_cancelled");
});
