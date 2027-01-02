/** Linux-only test host for the existing structured Stars stand. No HTTP entry
 * point, user programs, network tools or production registration. The caller
 * supplies a persistent private root and trusted tasks, never shell commands. */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  constants,
  closeSync,
  openSync,
  fsyncSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from "node:fs";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import type { CloudRunnerAdapter } from "./account-settings/cloud-runner-controller.js";
import {
  environmentWorkspace,
  observeIsolated,
  type StarsIsolatedTask
} from "./stars-isolated-environment.js";

type Allocation = Parameters<CloudRunnerAdapter["start"]>[0];
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const run = promisify(execFile);
const tools = ["/usr/bin/prlimit", "/usr/bin/taskset", "/usr/bin/timeout"] as const;
const exclusive = { flag: "wx", mode: 0o600, flush: true } as const;

function cpu() {
  if (process.platform !== "linux" || !tools.every((path) => existsSync(path))) return null;
  return (
    /^Cpus_allowed_list:\s*(\d+)/m.exec(readFileSync("/proc/self/status", "utf8"))?.[1] ?? null
  );
}

// The child runs only the bundled stand. Inputs stay in a separate JSON file.
// Strip in the parent in development because the jitless worker cannot load TS.
function standSource() {
  const path = new URL("./stars-isolated-environment.js", import.meta.url);
  if (existsSync(path)) return readFileSync(path, "utf8");
  return stripTypeScriptTypes(
    readFileSync(new URL("./stars-isolated-environment.ts", import.meta.url), "utf8")
  );
}
const worker = `
import { readFileSync as read, existsSync as exists } from "node:fs";
import { executeIsolated, StarsIsolatedError } from "./stand.mjs";
const { task, deadline } = JSON.parse(read("request.json", "utf8"));
try {
  executeIsolated("output", task, {
    onStep: () => !exists("cancel") && Date.now() < deadline
  });
} catch (error) {
  if (!(error instanceof StarsIsolatedError && error.code === "CANCELLED")) throw error;
}
`;

export class StarsLocalProcess implements CloudRunnerAdapter {
  private readonly root: string;
  constructor(
    root: string,
    private readonly resolveTask: (owner: string, lease: string) => StarsIsolatedTask | null
  ) {
    this.root = realpathSync(root);
    if (this.root.includes("*")) throw Error("STARS_INVALID_RUNNER_ROOT");
  }

  static available() {
    return cpu() !== null;
  }

  private slot(lease: string) {
    return join(this.root, "lease-" + sha(lease));
  }

  private request(owner: string, lease: string) {
    try {
      const data = JSON.parse(
        readFileSync(join(this.slot(lease), "work", "request.json"), "utf8")
      ) as { task: StarsIsolatedTask; lease: string };
      return data.lease === lease && data.task.holder === owner ? data.task : null;
    } catch {
      return null;
    }
  }

  observe(owner: string, lease: string) {
    const task = this.request(owner, lease);
    return task && observeIsolated(join(this.slot(lease), "work", "output"), task);
  }

  requestStop(owner: string, lease: string) {
    if (!this.request(owner, lease) || existsSync(join(this.slot(lease), "stopped.json")))
      return false;
    writeFileSync(join(this.slot(lease), "work", "cancel"), "", { mode: 0o600 });
    return true;
  }

  async start(a: Allocation) {
    const core = cpu();
    const deadline = Date.parse(a.expires_at);
    if (
      !core ||
      a.cpu_millis !== 1000 ||
      a.gpus !== 0 ||
      a.memory_mib !== 1024 ||
      !Number.isSafeInteger(a.duration_seconds) ||
      a.duration_seconds < 1 ||
      a.duration_seconds > 60 ||
      !Number.isFinite(deadline) ||
      deadline <= Date.now()
    )
      throw Error("STARS_UNSUPPORTED_ALLOCATION");
    const task = this.resolveTask(a.owner, a.lease_id);
    if (
      !task ||
      task.holder !== a.owner ||
      !/^[a-zA-Z0-9_-]{1,120}$/.test(task.task_id) ||
      !task.goal.trim() ||
      task.goal.length > 2000 ||
      !task.steps.length ||
      task.steps.length > 64 ||
      task.steps.some((step) => !step.trim() || step.length > 2000)
    )
      throw Error("STARS_INVALID_TASK");
    const input = JSON.stringify({ lease: a.lease_id, task, deadline });
    if (Buffer.byteLength(input) > 512 * 1024) throw Error("STARS_INVALID_TASK");
    const slot = this.slot(a.lease_id);
    // Keep both claims after exit. Even a late start in a different process
    // cannot reuse the same lease or run the same owner's task on a new lease.
    mkdirSync(slot, { mode: 0o700 });
    mkdirSync(join(this.root, "task-" + sha(JSON.stringify([a.owner, task.task_id]))), {
      mode: 0o700
    });
    const work = join(slot, "work");
    mkdirSync(work, { mode: 0o700 });
    mkdirSync(join(work, "output"), { mode: 0o700 });
    writeFileSync(join(work, "request.json"), input, exclusive);
    writeFileSync(join(slot, "stand.mjs"), standSource(), exclusive);
    const entry = join(slot, "worker.mjs");
    writeFileSync(entry, worker, exclusive);
    const ms = Math.min(deadline - Date.now(), a.duration_seconds * 1000);
    if (ms <= 0) throw Error("STARS_ALLOCATION_EXPIRED");
    // GNU timeout survives a lost API connection. A signal, timeout or lost
    // acknowledgement never creates stop evidence, even after a restart.
    await run(
      tools[2],
      [
        "--foreground",
        "--signal=KILL",
        String(ms / 1000),
        tools[1],
        "--cpu-list",
        core,
        tools[0],
        "--cpu=" + Math.ceil(ms / 1000),
        "--as=1073741824",
        "--fsize=1048576",
        "--nofile=64",
        "--core=0",
        process.execPath,
        "--max-old-space-size=96",
        "--jitless",
        "--permission",
        "--allow-fs-read=" + work,
        "--allow-fs-write=" + join(work, "output"),
        "--allow-fs-read=" + entry,
        "--allow-fs-read=" + join(slot, "stand.mjs"),
        entry
      ],
      { cwd: work, env: {}, maxBuffer: 16384 }
    );
    const view = this.observe(a.owner, a.lease_id);
    if (!view || (view.status !== "completed" && view.status !== "cancelled"))
      throw Error("STARS_MISSING_TERMINAL_OBSERVATION");
    const folder = environmentWorkspace(join(work, "output"), "local", task.task_id);
    const files = ["status.json", "checkpoint.json", "observation.json"];
    if (view.status === "completed") files.push("report.txt");
    for (const file of [...files, "."]) {
      const fd = openSync(join(folder, file), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        fsyncSync(fd);
        if (file !== "." && file !== "observation.json") {
          const bytes = readFileSync(fd);
          const hash = createHash("sha256").update(bytes).digest("hex");
          if (
            !view.artifacts.some(
              (a) => a.name === file && a.sha256 === hash && a.bytes === bytes.length
            )
          )
            throw Error("STARS_ARTIFACT_MISMATCH");
        }
      } finally {
        closeSync(fd);
      }
    }
    writeFileSync(
      join(slot, "stopped.json"),
      JSON.stringify({
        owner: a.owner,
        lease_id: a.lease_id,
        exit: 0,
        status: view.status,
        observation: sha(JSON.stringify(view))
      }),
      exclusive
    );
  }

  async verifyStopped(owner: string, lease: string) {
    try {
      const bytes = await readFile(join(this.slot(lease), "stopped.json"), "utf8");
      const receipt = JSON.parse(bytes) as {
        owner: string;
        lease_id: string;
        exit: number;
        status: string;
        observation: string;
      };
      const view = this.observe(owner, lease);
      if (
        receipt.owner !== owner ||
        receipt.lease_id !== lease ||
        receipt.exit !== 0 ||
        !view ||
        !["completed", "cancelled"].includes(view.status) ||
        receipt.status !== view.status ||
        receipt.observation !== sha(JSON.stringify(view))
      )
        return null;
      return { owner, lease_id: lease, stopped: true as const, evidence_sha256: sha(bytes) };
    } catch {
      return null;
    }
  }
}
