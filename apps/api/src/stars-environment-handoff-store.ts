/** Durable, idempotent store for Stars environment handoffs. Each handoff is
 * written atomically before a new runner lease becomes active; a crash between
 * "source cancelled" and "target active" is recovered by reading the record,
 * never by repeating an external action. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StarsEnvironmentHandoff } from "@cosmora/core";

export type StoredHandoff = {
  handoff: StarsEnvironmentHandoff;
  state: "prepared" | "source_cancelled" | "target_active" | "failed";
  prepared_at: string;
  updated_at: string;
};

const fileFor = (root: string, taskId: string) =>
  join(root, `${taskId.replace(/[^a-zA-Z0-9_-]/gu, "_")}.json`);

function atomicWrite(path: string, value: StoredHandoff): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2), "utf8");
  renameSync(temporary, path);
}

export function createHandoffStore(root: string) {
  mkdirSync(root, { recursive: true });
  return {
    /** Idempotent: same handoff bytes replay the same stored record. */
    prepare(handoff: StarsEnvironmentHandoff, at: string): StoredHandoff {
      const path = fileFor(root, handoff.task_id);
      if (existsSync(path)) {
        const stored = JSON.parse(readFileSync(path, "utf8")) as StoredHandoff;
        const fingerprint = createHash("sha256")
          .update(JSON.stringify(stored.handoff))
          .digest("hex");
        const incoming = createHash("sha256").update(JSON.stringify(handoff)).digest("hex");
        if (fingerprint !== incoming) throw new Error("HANDOFF_CONFLICT");
        return stored;
      }
      const stored: StoredHandoff = {
        handoff,
        state: "prepared",
        prepared_at: at,
        updated_at: at
      };
      atomicWrite(path, stored);
      return stored;
    },
    markSourceCancelled(taskId: string, at: string): StoredHandoff {
      const path = fileFor(root, taskId);
      if (!existsSync(path)) throw new Error("HANDOFF_NOT_FOUND");
      const stored = JSON.parse(readFileSync(path, "utf8")) as StoredHandoff;
      const next: StoredHandoff = { ...stored, state: "source_cancelled", updated_at: at };
      atomicWrite(path, next);
      return next;
    },
    activateTarget(taskId: string, at: string): StoredHandoff {
      const path = fileFor(root, taskId);
      if (!existsSync(path)) throw new Error("HANDOFF_NOT_FOUND");
      const stored = JSON.parse(readFileSync(path, "utf8")) as StoredHandoff;
      if (!["prepared", "source_cancelled"].includes(stored.state))
        throw new Error("HANDOFF_INVALID_STATE");
      const next: StoredHandoff = { ...stored, state: "target_active", updated_at: at };
      atomicWrite(path, next);
      return next;
    },
    /** After a crash, the record alone decides where to continue. */
    recover(taskId: string): StoredHandoff | null {
      const path = fileFor(root, taskId);
      if (!existsSync(path)) return null;
      try {
        return JSON.parse(readFileSync(path, "utf8")) as StoredHandoff;
      } catch {
        return null;
      }
    },
    fail(taskId: string, reason: string): StoredHandoff | null {
      const path = fileFor(root, taskId);
      if (!existsSync(path)) return null;
      const stored = JSON.parse(readFileSync(path, "utf8")) as StoredHandoff;
      const next: StoredHandoff = {
        ...stored,
        state: "failed",
        updated_at: new Date().toISOString(),
        handoff: {
          ...stored.handoff,
          unfinished_operations: [...stored.handoff.unfinished_operations, reason]
        }
      };
      atomicWrite(path, next);
      return next;
    }
  };
}
