/** Explicit local/remote runner selection for Stars task transfer. This is a
 * contract boundary only: no environment is created, no VPS is contacted and
 * no task is dispatched here. A remote runner must provide a real isolated
 * adapter; synthetic fixtures are never claimed as production cloud. */
export type StarsRunnerKind = "local" | "remote";
export type StarsRunnerLease = {
  lease_id: string;
  runner: StarsRunnerKind;
  task_id: string;
  holder: string;
  expires_at: string;
  heartbeat_at: string | null;
  status: "requested" | "active" | "cancelled" | "expired" | "completed";
  artifacts: string[];
  checkpoint: string | null;
};
export class StarsRunnerConflict extends Error {
  constructor(
    readonly code: "UNKNOWN_RUNNER" | "LEASE_NOT_ACTIVE" | "DOUBLE_LEASE" | "INVALID_CHECKPOINT"
  ) {
    super(code);
  }
}
export function requestRunnerLease(input: {
  lease_id: string;
  runner: StarsRunnerKind;
  task_id: string;
  holder: string;
  expires_at: string;
  active: StarsRunnerLease[];
}): StarsRunnerLease {
  if (!["local", "remote"].includes(input.runner)) throw new StarsRunnerConflict("UNKNOWN_RUNNER");
  if (
    !input.task_id.trim() ||
    !input.holder.trim() ||
    !input.lease_id.trim() ||
    !Number.isFinite(Date.parse(input.expires_at))
  )
    throw new StarsRunnerConflict("LEASE_NOT_ACTIVE");
  if (
    input.active.some(
      (lease) =>
        lease.lease_id === input.lease_id ||
        (lease.task_id === input.task_id &&
          (lease.status === "active" || lease.status === "requested"))
    )
  )
    throw new StarsRunnerConflict("DOUBLE_LEASE");
  return {
    lease_id: input.lease_id,
    runner: input.runner,
    task_id: input.task_id,
    holder: input.holder,
    expires_at: input.expires_at,
    heartbeat_at: null,
    status: "requested",
    artifacts: [],
    checkpoint: null
  };
}
export function heartbeat(lease: StarsRunnerLease, at: string): StarsRunnerLease {
  const time = Date.parse(at);
  if (
    (lease.status !== "active" && lease.status !== "requested") ||
    !(time < Date.parse(lease.expires_at)) ||
    (lease.heartbeat_at !== null && !(time >= Date.parse(lease.heartbeat_at)))
  )
    throw new StarsRunnerConflict("LEASE_NOT_ACTIVE");
  return { ...lease, heartbeat_at: at, status: "active" };
}
export function cancelLease(lease: StarsRunnerLease): StarsRunnerLease {
  if (lease.status === "completed" || lease.status === "cancelled") return lease;
  return { ...lease, status: "cancelled" };
}

/** Match both lease snapshots against the authoritative registry before activation. */
export function assertRunnerTransfer(
  source: StarsRunnerLease,
  target: StarsRunnerLease,
  registry: StarsRunnerLease[]
) {
  const sameLease = (expected: StarsRunnerLease) => {
    const matches = registry.filter((item) => item.lease_id === expected.lease_id);
    const actual = matches[0];
    return (
      matches.length === 1 &&
      actual &&
      actual.status === expected.status &&
      actual.task_id === expected.task_id &&
      actual.runner === expected.runner &&
      actual.holder === expected.holder &&
      actual.expires_at === expected.expires_at &&
      actual.heartbeat_at === expected.heartbeat_at &&
      actual.checkpoint === expected.checkpoint
    );
  };
  if (
    source.status !== "active" ||
    target.status !== "requested" ||
    source.task_id !== target.task_id ||
    source.lease_id === target.lease_id ||
    !sameLease(source) ||
    !sameLease(target) ||
    registry.some(
      (l) => l.task_id === source.task_id && l.status === "active" && l.lease_id !== source.lease_id
    )
  )
    throw new StarsRunnerConflict("DOUBLE_LEASE");
  const now = Date.now();
  for (const lease of [source, target]) {
    if (
      !(now < Date.parse(lease.expires_at)) ||
      (lease.heartbeat_at !== null && !(Date.parse(lease.heartbeat_at) <= now))
    )
      throw new StarsRunnerConflict("LEASE_NOT_ACTIVE");
  }
}

/** Move an unfinished task between runners. Exactly one lease stays active for
 * the task: the source lease is marked cancelled and the target lease must not
 * double-book it. Transfer only task identity and completed step names. */
export function transferRunnerLease(input: {
  source: StarsRunnerLease;
  target: StarsRunnerLease;
  active: StarsRunnerLease[];
  checkpoint?: Record<string, unknown> | null;
}): {
  source: StarsRunnerLease;
  target: StarsRunnerLease;
  checkpoint: Record<string, unknown> | null;
} {
  if (input.source.task_id !== input.target.task_id)
    throw new StarsRunnerConflict("UNKNOWN_RUNNER");
  if (input.source.status !== "active") throw new StarsRunnerConflict("LEASE_NOT_ACTIVE");
  assertRunnerTransfer(input.source, input.target, input.active);
  const source: StarsRunnerLease = { ...input.source, status: "cancelled" };
  const target: StarsRunnerLease = { ...input.target, status: "active" };
  let checkpoint: Record<string, unknown> | null = null;
  if (input.checkpoint != null) {
    const { task_id, completed, completed_steps } = input.checkpoint;
    const values = completed ?? completed_steps;
    const steps: unknown[] = Array.isArray(values) ? Array.from(values) : [];
    if (
      (task_id !== undefined && task_id !== source.task_id) ||
      (completed !== undefined && completed_steps !== undefined) ||
      !Array.isArray(values) ||
      !steps.every((step) => typeof step === "string")
    )
      throw new StarsRunnerConflict("INVALID_CHECKPOINT");
    checkpoint = {
      ...(task_id !== undefined ? { task_id } : {}),
      [completed !== undefined ? "completed" : "completed_steps"]: [...steps]
    };
  }
  return { source, target, checkpoint };
}
