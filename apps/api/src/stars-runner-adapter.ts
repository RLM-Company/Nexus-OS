import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Isolated Stars runner adapter for tests. It really writes artifacts and a
 * checkpoint into a dedicated temp workspace, but it is NOT a cloud runner and
 * never contacts a VPS. Production remote runners plug in at the same lease
 * boundary with a real environment adapter. */
export type IsolatedRunnerTask = {
  task_id: string;
  holder: string;
  goal: string;
  steps: string[];
};
export type IsolatedRunnerResult = {
  task_id: string;
  workspace: string;
  checkpoint: string;
  artifacts: Array<{ name: string; sha256: string }>;
  completed: boolean;
  cancelled: boolean;
};
export class IsolatedRunnerError extends Error {
  constructor(readonly code: "CANCELLED" | "ALREADY_DONE" | "INVALID_TASK" | "INVALID_CHECKPOINT") {
    super(code);
  }
}

function workspaceFor(root: string, task: IsolatedRunnerTask): string {
  if (!task.task_id || !task.holder || !task.steps.length)
    throw new IsolatedRunnerError("INVALID_TASK");
  return join(root, task.task_id.replace(/[^a-zA-Z0-9_-]/gu, "_"));
}

export function dispatchIsolatedRunner(
  root: string,
  task: IsolatedRunnerTask,
  onStep?: (index: number) => boolean | void
): IsolatedRunnerResult {
  return executeSteps(workspaceFor(root, task), task, [], onStep);
}

function executeSteps(
  workspace: string,
  task: IsolatedRunnerTask,
  completed: string[],
  onStep?: (index: number) => boolean | void
): IsolatedRunnerResult {
  mkdirSync(workspace, { recursive: true });
  if (
    existsSync(join(workspace, "status.json")) &&
    (JSON.parse(readFileSync(join(workspace, "status.json"), "utf8")) as { status?: string })
      .status === "completed"
  )
    throw new IsolatedRunnerError("ALREADY_DONE");
  const checkpoint = join(workspace, "checkpoint.json");
  const saveCheckpoint = () =>
    writeFileSync(
      checkpoint,
      JSON.stringify({ task_id: task.task_id, holder: task.holder, completed }, null, 2)
    );
  saveCheckpoint();
  for (let index = completed.length; index < task.steps.length; index++) {
    const step = task.steps[index]!;
    if (onStep?.(index) === false) {
      writeFileSync(
        join(workspace, "status.json"),
        JSON.stringify({ status: "cancelled", completed, cancelled: true }, null, 2)
      );
      throw new IsolatedRunnerError("CANCELLED");
    }
    completed.push(step);
    saveCheckpoint();
  }
  const reportPath = join(workspace, "report.txt");
  writeFileSync(reportPath, `${task.goal}\n${completed.join("\n")}\n`, "utf8");
  writeFileSync(
    join(workspace, "status.json"),
    JSON.stringify({ status: "completed", completed, cancelled: false }, null, 2)
  );
  const bytes = readFileSync(reportPath);
  return {
    task_id: task.task_id,
    workspace,
    checkpoint,
    artifacts: [{ name: "report.txt", sha256: createHash("sha256").update(bytes).digest("hex") }],
    completed: true,
    cancelled: false
  };
}

/** Resume from a checkpoint in this workspace or import a handed-off checkpoint once. */
export function resumeIsolatedRunner(
  root: string,
  task: IsolatedRunnerTask,
  options?: {
    transferred?: Record<string, unknown> | null;
    onStep?: (index: number) => boolean | void;
  }
): IsolatedRunnerResult {
  const workspace = workspaceFor(root, task);
  const path = join(workspace, "checkpoint.json");
  let checkpoint = options?.transferred;
  if (existsSync(path)) {
    try {
      checkpoint = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> | null;
    } catch {
      throw new IsolatedRunnerError("INVALID_CHECKPOINT");
    }
    if (!checkpoint) throw new IsolatedRunnerError("INVALID_CHECKPOINT");
  }
  if (!checkpoint) throw new IsolatedRunnerError("INVALID_CHECKPOINT");
  const { completed } = checkpoint;
  if (
    checkpoint.task_id !== task.task_id ||
    !Array.isArray(completed) ||
    completed.length > task.steps.length ||
    completed.some((step, index) => step !== task.steps[index])
  ) {
    throw new IsolatedRunnerError("INVALID_CHECKPOINT");
  }
  return executeSteps(workspace, task, task.steps.slice(0, completed.length), options?.onStep);
}
