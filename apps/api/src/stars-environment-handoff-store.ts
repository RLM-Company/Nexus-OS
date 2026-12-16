/** Durable handoff state. All transitions serialize on the same per-task
 * filesystem lock. A crashed writer leaves a fence requiring reconciliation;
 * never infer source cancellation from a timeout or steal a stale lock. */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { join } from "node:path";
import { validateHandoffRecord, type StarsEnvironmentHandoff } from "@cosmora/core";

export type StoredHandoff = {
  handoff: StarsEnvironmentHandoff;
  state: "prepared" | "source_cancelled" | "target_active" | "failed";
  prepared_at: string;
  updated_at: string;
};

function fileFor(root: string, taskId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(taskId)) throw Error("HANDOFF_INVALID_TASK");
  return join(root, taskId + ".json");
}
function atomicWrite(path: string, value: StoredHandoff): void {
  const temporary = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2), {
      encoding: "utf8",
      flag: "wx",
      flush: true
    });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
function locked<T>(path: string, run: () => T): T {
  const lock = path + ".lock";
  try {
    mkdirSync(lock);
  } catch {
    throw Error("HANDOFF_FENCED");
  }
  try {
    return run();
  } finally {
    rmdirSync(lock);
  }
}
function checkTime(at: string, earliest: string) {
  if (typeof at !== "string" || !(Date.parse(at) >= Date.parse(earliest)))
    throw Error("HANDOFF_INVALID_TIME");
}
function read(path: string, taskId: string): StoredHandoff | null {
  if (!existsSync(path)) return null;
  // Corruption is not equivalent to a missing operation.
  try {
    const value = JSON.parse(readFileSync(path, "utf8")) as StoredHandoff;
    validateHandoffRecord(value.handoff);
    if (
      value.handoff.task_id !== taskId ||
      !["prepared", "source_cancelled", "target_active", "failed"].includes(value.state)
    )
      throw Error("HANDOFF_INVALID_STATE");
    checkTime(value.prepared_at, value.handoff.created_at);
    checkTime(value.updated_at, value.prepared_at);
    return value;
  } catch {
    throw Error("HANDOFF_CORRUPT");
  }
}
function fingerprint(handoff: StarsEnvironmentHandoff): string {
  return createHash("sha256").update(JSON.stringify(handoff)).digest("hex");
}

export function createHandoffStore(root: string) {
  mkdirSync(root, { recursive: true });
  return {
    prepare(handoff: StarsEnvironmentHandoff, at: string): StoredHandoff {
      const path = fileFor(root, handoff.task_id);
      return locked(path, () => {
        validateHandoffRecord(handoff);
        const previous = read(path, handoff.task_id);
        if (previous) {
          if (fingerprint(previous.handoff) !== fingerprint(handoff))
            throw Error("HANDOFF_CONFLICT");
          return previous;
        }
        checkTime(at, handoff.created_at);
        const stored: StoredHandoff = {
          handoff,
          state: "prepared",
          prepared_at: at,
          updated_at: at
        };
        atomicWrite(path, stored);
        return stored;
      });
    },
    markSourceCancelled(taskId: string, at: string): StoredHandoff {
      const path = fileFor(root, taskId);
      return locked(path, () => {
        const stored = read(path, taskId);
        if (!stored) throw Error("HANDOFF_NOT_FOUND");
        if (stored.state === "source_cancelled") return stored;
        if (stored.state !== "prepared") throw Error("HANDOFF_INVALID_STATE");
        checkTime(at, stored.updated_at);
        const next: StoredHandoff = { ...stored, state: "source_cancelled", updated_at: at };
        atomicWrite(path, next);
        return next;
      });
    },
    activateTarget(taskId: string, at: string): StoredHandoff {
      const path = fileFor(root, taskId);
      return locked(path, () => {
        const stored = read(path, taskId);
        if (!stored) throw Error("HANDOFF_NOT_FOUND");
        if (stored.state !== "source_cancelled") throw Error("HANDOFF_INVALID_STATE");
        checkTime(at, stored.updated_at);
        const next: StoredHandoff = { ...stored, state: "target_active", updated_at: at };
        atomicWrite(path, next);
        return next;
      });
    },
    recover(taskId: string): StoredHandoff | null {
      const path = fileFor(root, taskId);
      return locked(path, () => read(path, taskId));
    },
    fail(taskId: string, reason: string): StoredHandoff | null {
      const path = fileFor(root, taskId);
      return locked(path, () => {
        const stored = read(path, taskId);
        if (!stored) return null;
        if (stored.state === "failed") return stored;
        if (stored.state === "target_active") throw Error("HANDOFF_INVALID_STATE");
        if (!reason.trim()) throw Error("HANDOFF_INVALID_REASON");
        const next: StoredHandoff = {
          ...stored,
          state: "failed",
          updated_at: new Date(Math.max(Date.now(), Date.parse(stored.updated_at))).toISOString(),
          handoff: {
            ...stored.handoff,
            unfinished_operations: [...stored.handoff.unfinished_operations, reason]
          }
        };
        atomicWrite(path, next);
        return next;
      });
    }
  };
}
