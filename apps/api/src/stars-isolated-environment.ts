/** Isolated local Stars execution environment (a real local sandbox, NOT a
 * cloud computer). It executes bounded structured steps in a dedicated
 * workspace, records content-addressed artifacts, exposes an observation
 * snapshot, and cleans the workspace on request. No model, no network, no
 * host automation and no credentials are used here. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type StarsIsolatedTask = {
  task_id: string;
  holder: string;
  goal: string;
  steps: string[];
};

export type StarsEnvironmentCapabilities = {
  kind: "local";
  available: boolean;
  reason: string | null;
  max_steps: number;
  max_goal_chars: number;
  max_artifact_bytes: number;
  supports: {
    workspace: boolean;
    checkpoint: boolean;
    observation: boolean;
    cleanup: boolean;
    desktop: false;
    browser: false;
  };
};

export type StarsObservation = {
  task_id: string;
  holder: string;
  status: "idle" | "running" | "completed" | "cancelled";
  completed_steps: number;
  total_steps: number;
  artifacts: Array<{ name: string; sha256: string; bytes: number }>;
  updated_at: string;
};

export type IsolatedExecutionResult = {
  task_id: string;
  workspace: string;
  checkpoint: string;
  observation: StarsObservation;
  artifacts: Array<{ name: string; sha256: string; bytes: number }>;
  completed: boolean;
  cancelled: boolean;
};

export class StarsIsolatedError extends Error {
  constructor(
    readonly code:
      | "UNAVAILABLE"
      | "INVALID_TASK"
      | "LIMIT_EXCEEDED"
      | "ALREADY_DONE"
      | "INVALID_CHECKPOINT"
      | "CANCELLED"
  ) {
    super(code);
  }
}

const DEFAULT_LIMITS = {
  max_steps: 64,
  max_goal_chars: 2000,
  max_artifact_bytes: 512 * 1024
} as const;

export function describeIsolatedEnvironment(
  root: string,
  limits: Partial<typeof DEFAULT_LIMITS> = {}
): StarsEnvironmentCapabilities {
  const merged = { ...DEFAULT_LIMITS, ...limits };
  const available = !!root && existsSync(root) && merged.max_steps > 0;
  return {
    kind: "local",
    available,
    reason: available ? null : "WORKSPACE_ROOT_UNAVAILABLE",
    max_steps: merged.max_steps,
    max_goal_chars: merged.max_goal_chars,
    max_artifact_bytes: merged.max_artifact_bytes,
    supports: {
      workspace: true,
      checkpoint: true,
      observation: true,
      cleanup: true,
      desktop: false,
      browser: false
    }
  };
}

function artifactList(workspace: string): Array<{ name: string; sha256: string; bytes: number }> {
  const result: Array<{ name: string; sha256: string; bytes: number }> = [];
  for (const name of readdirSync(workspace).sort()) {
    if (!/^[a-zA-Z0-9_.-]+$/.test(name)) continue;
    const bytes = readFileSync(join(workspace, name));
    result.push({
      name,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length
    });
  }
  return result;
}

function writeObservation(workspace: string, value: StarsObservation): void {
  writeFileSync(join(workspace, "observation.json"), JSON.stringify(value, null, 2), "utf8");
}

/** Execute a bounded task in a dedicated workspace. Each step is persisted
 * before the next one starts; cancellation keeps completed steps intact. */
export function executeIsolated(
  root: string,
  task: StarsIsolatedTask,
  options: {
    limits?: Partial<typeof DEFAULT_LIMITS>;
    onStep?: (index: number) => boolean | void;
  } = {}
): IsolatedExecutionResult {
  const caps = describeIsolatedEnvironment(root, options.limits);
  if (!caps.available) throw new StarsIsolatedError("UNAVAILABLE");
  if (
    task.goal.length > caps.max_goal_chars ||
    task.steps.length > caps.max_steps ||
    task.steps.some((step) => !step.trim() || step.length > caps.max_goal_chars)
  )
    throw new StarsIsolatedError("LIMIT_EXCEEDED");
  // A real task workspace is namespaced by environment so a local run and a
  // remote run can never share files for the same task id.
  const workspace = environmentWorkspace(root, "local", task.task_id);
  mkdirSync(workspace, { recursive: true });
  const statusPath = join(workspace, "status.json");
  if (existsSync(statusPath)) {
    const status = JSON.parse(readFileSync(statusPath, "utf8")) as { status?: string };
    if (status.status === "completed") throw new StarsIsolatedError("ALREADY_DONE");
  }
  const checkpointPath = join(workspace, "checkpoint.json");
  const completed: string[] = [];
  const saveCheckpoint = () =>
    writeFileSync(
      checkpointPath,
      JSON.stringify({ task_id: task.task_id, holder: task.holder, completed }, null, 2),
      "utf8"
    );
  const observe = (status: StarsObservation["status"]) => {
    const value: StarsObservation = {
      task_id: task.task_id,
      holder: task.holder,
      status,
      completed_steps: completed.length,
      total_steps: task.steps.length,
      artifacts: artifactList(workspace),
      updated_at: new Date().toISOString()
    };
    writeObservation(workspace, value);
    return value;
  };
  saveCheckpoint();
  let observation = observe("running");
  for (let index = 0; index < task.steps.length; index += 1) {
    if (options.onStep?.(index) === false) {
      writeFileSync(
        statusPath,
        JSON.stringify({ status: "cancelled", completed, cancelled: true }, null, 2),
        "utf8"
      );
      observation = observe("cancelled");
      throw new StarsIsolatedError("CANCELLED");
    }
    completed.push(task.steps[index]!);
    saveCheckpoint();
  }
  const report = `${task.goal}\n${completed.join("\n")}\n`;
  if (Buffer.byteLength(report, "utf8") > caps.max_artifact_bytes)
    throw new StarsIsolatedError("LIMIT_EXCEEDED");
  writeFileSync(join(workspace, "report.txt"), report, "utf8");
  writeFileSync(
    statusPath,
    JSON.stringify({ status: "completed", completed, cancelled: false }, null, 2),
    "utf8"
  );
  observation = observe("completed");
  return {
    task_id: task.task_id,
    workspace,
    checkpoint: checkpointPath,
    observation,
    artifacts: artifactList(workspace),
    completed: true,
    cancelled: false
  };
}

/** Read the latest durable observation; never executes anything. */
export function observeIsolated(root: string, task: StarsIsolatedTask): StarsObservation | null {
  const workspace = environmentWorkspace(root, "local", task.task_id);
  const path = join(workspace, "observation.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as StarsObservation;
  } catch {
    return null;
  }
}

/** Destroy only this task's namespaced workspace. Refuses traversal. */
export function cleanupIsolated(root: string, kind: "local" | "remote", taskId: string): boolean {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(taskId)) return false;
  const target = environmentWorkspace(root, kind, taskId);
  if (!target.startsWith(root)) return false;
  rmSync(target, { recursive: true, force: true });
  return !existsSync(target);
}

/** Stable per-environment workspace root, distinct from another runner's root. */
export function environmentWorkspace(
  root: string,
  kind: "local" | "remote",
  taskId: string
): string {
  if (!/^[a-zA-Z0-9_-]{1,120}$/.test(taskId)) throw new StarsIsolatedError("INVALID_TASK");
  return join(root, `stars-${kind}`, taskId);
}

export const isolatedRunId = () => randomUUID();
