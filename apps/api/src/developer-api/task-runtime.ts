import { createHash } from "node:crypto";
import type { DeveloperTaskRequest, DeveloperTaskView } from "@cosmora/contracts";
import {
  DeveloperApiError,
  ManagerWorkConflict,
  type DeveloperApiStore,
  type ManagerWorkStore,
  type ProjectStore
} from "@cosmora/db";
import type { ManagerWorkCoordinator } from "../manager-work-coordinator.js";

type Binding = NonNullable<ReturnType<DeveloperApiStore["taskBinding"]>>;

/** Durable admission/projection bridge. Work owns execution, leases, approvals and artifacts. */
export class DeveloperTaskRuntime {
  private timer: ReturnType<typeof setInterval> | undefined;
  private cursor = "";
  constructor(
    private readonly options: {
      tasks: DeveloperApiStore;
      works: ManagerWorkStore;
      projects: ProjectStore;
      coordinator: ManagerWorkCoordinator;
      outputTokens: number;
      inputTokens: number;
    }
  ) {}

  start() {
    if (this.timer) return;
    this.reconcile();
    this.timer = setInterval(() => this.reconcile(), 250);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  create(owner: string, key: string, input: DeveloperTaskRequest) {
    if (!input.project_id) throw new DeveloperApiError("PROJECT_REQUIRED");
    if (input.files?.length) throw new DeveloperApiError("FILES_UNSUPPORTED");
    if (!this.options.projects.getProject(input.project_id, owner))
      throw new DeveloperApiError("PROJECT_NOT_FOUND");
    this.options.tasks.requireScope(key, "tasks.write");
    const task = this.options.tasks.createTask(owner, key, input);
    const binding = this.options.tasks.bindTask(owner, key, task.task_id, input.project_id);
    this.sync(binding);
    return this.get(owner, key, task.task_id);
  }

  list(owner: string, key: string) {
    return this.options.tasks.listTasks(owner, key).flatMap((t) => {
      try {
        return [this.get(owner, key, t.task_id)];
      } catch (error) {
        if (error instanceof DeveloperApiError && error.code === "TASK_NOT_FOUND") return [];
        throw error;
      }
    });
  }

  get(owner: string, key: string, id: string): DeveloperTaskView {
    const task = this.options.tasks.taskForKey(owner, key, id);
    const binding = this.options.tasks.taskBinding(owner, key, id);
    if (!binding) return task;
    if (!this.options.projects.getProject(binding.project_id, owner))
      throw new DeveloperApiError("TASK_NOT_FOUND");
    this.sync(binding);
    const updated = this.options.tasks.taskForKey(owner, key, id);
    const current = this.options.tasks.taskBinding(owner, key, id);
    const work = current?.work_id ? this.options.works.get(current.work_id, owner) : null;
    return {
      ...updated,
      project_id: binding.project_id,
      error_code: current?.last_error ?? null,
      ...(work
        ? {
            work_id: work.id,
            execution_status: work.status,
            error_code: current?.last_error ?? work.error_code,
            ...(updated.status === "completed"
              ? {
                  files: (work.draft?.files ?? []).map((f) => {
                    const content = this.options.works.file(work.id, owner, f.name);
                    if (content === null) throw new DeveloperApiError("FILE_NOT_FOUND");
                    return {
                      name: f.name,
                      bytes: Buffer.byteLength(content),
                      sha256: createHash("sha256").update(content).digest("hex"),
                      download_url: `/api/v1/developer/v1/tasks/${id}/files/${encodeURIComponent(f.name)}`
                    };
                  })
                }
              : {})
          }
        : {})
    };
  }

  cancel(owner: string, key: string, id: string) {
    const task = this.options.tasks.taskForKey(owner, key, id);
    if (["completed", "failed", "cancelled"].includes(task.status)) return this.get(owner, key, id);
    const binding = this.options.tasks.taskBinding(owner, key, id);
    const work = binding?.work_id ? this.options.works.get(binding.work_id, owner) : null;
    if (work && !["completed", "failed", "cancelled"].includes(work.status))
      this.options.coordinator.control(work.id, owner, work.version, "cancel");
    // Publication may already have committed. Never report a completed Work as cancelled.
    if (work?.status === "completed") return this.get(owner, key, id);
    this.options.tasks.setTaskStatus(owner, id, "cancelled");
    return this.get(owner, key, id);
  }

  file(owner: string, key: string, id: string, name: string) {
    const task = this.get(owner, key, id);
    if (task.status !== "completed" || !task.files?.some((f) => f.name === name) || !task.work_id)
      throw new DeveloperApiError("FILE_NOT_FOUND");
    const content = this.options.works.file(task.work_id, owner, name);
    if (content === null) throw new DeveloperApiError("FILE_NOT_FOUND");
    return content;
  }

  reconcile() {
    const batch = this.options.tasks.pendingTaskBindings(this.cursor);
    this.cursor = batch.length === 100 ? batch[batch.length - 1]!.task_id : "";
    for (const b of batch) {
      try {
        this.sync(b);
      } catch (error) {
        // One fenced owner or stale Work cannot stall unrelated clients.
        if (
          (error instanceof DeveloperApiError &&
            ["OWNER_DATA_FENCED", "TASK_NOT_FOUND"].includes(error.code)) ||
          (error instanceof ManagerWorkConflict &&
            ["OWNER_DATA_FENCED", "OWNER_QUIESCED"].includes(error.message))
        )
          continue;
        if (error instanceof ManagerWorkConflict && error.message === "STALE_EXECUTION") {
          this.options.tasks.setTaskBindingError(
            b.owner_id,
            b.key_id,
            b.task_id,
            "TASK_SYNC_RETRY"
          );
          continue;
        }
        // Persist a bounded diagnostic, never an exception message containing client data.
        this.options.tasks.setTaskBindingError(b.owner_id, b.key_id, b.task_id, "TASK_SYNC_FAILED");
        this.options.tasks.setTaskStatus(b.owner_id, b.task_id, "failed");
      }
    }
  }

  private sync(b: Binding) {
    const { tasks, works, projects, coordinator } = this.options;
    const task = tasks.taskForKey(b.owner_id, b.key_id, b.task_id);
    if (task.status === "cancelled") return;
    let work = b.work_id ? works.get(b.work_id, b.owner_id) : null;
    try {
      tasks.requireScope(b.key_id, "tasks.write");
    } catch (error) {
      if (
        error instanceof DeveloperApiError &&
        ["KEY_REVOKED", "KEY_EXPIRED", "SCOPE_DENIED"].includes(error.code)
      ) {
        if (work && !["completed", "failed", "cancelled"].includes(work.status))
          coordinator.control(work.id, b.owner_id, work.version, "cancel");
        if (b.last_error === "TASK_SYNC_RETRY")
          tasks.setTaskBindingError(b.owner_id, b.key_id, b.task_id, null);
        tasks.setTaskStatus(
          b.owner_id,
          b.task_id,
          work?.status === "completed" ? "completed" : "cancelled"
        );
        return;
      }
      throw error;
    }
    if (!projects.getProject(b.project_id, b.owner_id)) {
      if (work && !["completed", "failed", "cancelled"].includes(work.status))
        coordinator.control(work.id, b.owner_id, work.version, "cancel");
      tasks.setTaskStatus(b.owner_id, b.task_id, "failed");
      return;
    }
    if (!b.work_id) {
      if (["completed", "failed"].includes(task.status)) return;
      const recovered = tasks.recoverTaskWork(b.owner_id, b.key_id, b.task_id);
      if (recovered) {
        work = works.get(recovered, b.owner_id);
        if (!work || work.request.goal !== task.goal) throw new DeveloperApiError("TASK_CONFLICT");
      }
      try {
        work ??= works.create(b.project_id, b.owner_id, b.key_id, {
          client_request_id: "developer-task-" + b.task_id,
          goal: task.goal,
          worker_role: "analyst",
          require_critic: true,
          max_model_requests: 3,
          max_input_tokens: this.options.inputTokens,
          max_output_tokens: this.options.outputTokens
        });
      } catch (error) {
        if (!(error instanceof ManagerWorkConflict)) throw error;
        if (["OWNER_DATA_FENCED", "OWNER_QUIESCED"].includes(error.message)) throw error;
        const code = ["WORK_QUEUE_LIMIT", "PROJECT_CANCELLED", "IDEMPOTENCY_CONFLICT"].includes(
          error.message
        )
          ? error.message
          : "TASK_ADMISSION_FAILED";
        tasks.setTaskBindingError(b.owner_id, b.key_id, b.task_id, code);
        if (code !== "WORK_QUEUE_LIMIT") tasks.setTaskStatus(b.owner_id, b.task_id, "failed");
        return;
      }
      if (!work) {
        tasks.setTaskStatus(b.owner_id, b.task_id, "failed");
        return;
      }
      tasks.attachWork(b.owner_id, b.key_id, b.task_id, work.id);
      tasks.setTaskBindingError(b.owner_id, b.key_id, b.task_id, null);
    }
    if (!work) {
      tasks.setTaskStatus(b.owner_id, b.task_id, "failed");
      return;
    }
    const status: DeveloperTaskView["status"] = ["completed", "failed", "cancelled"].includes(
      work.status
    )
      ? (work.status as "completed" | "failed" | "cancelled")
      : work.status === "queued"
        ? "queued"
        : "running";
    const firstFile = status === "completed" ? (work.draft?.files[0]?.name ?? null) : null;
    if (status === "completed")
      for (const f of work.draft?.files ?? [])
        if (works.file(work.id, b.owner_id, f.name) === null)
          throw new DeveloperApiError("FILE_NOT_FOUND");
    if (task.status !== status || task.result_file !== firstFile)
      tasks.setTaskStatus(b.owner_id, b.task_id, status, firstFile);
    if (b.last_error === "TASK_SYNC_RETRY")
      tasks.setTaskBindingError(b.owner_id, b.key_id, b.task_id, null);
  }
}
