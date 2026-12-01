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
  constructor(readonly code: "UNKNOWN_RUNNER" | "LEASE_NOT_ACTIVE" | "DOUBLE_LEASE") {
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
  if (input.active.some((lease) => lease.task_id === input.task_id && lease.status === "active"))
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
  if (lease.status !== "active" && lease.status !== "requested")
    throw new StarsRunnerConflict("LEASE_NOT_ACTIVE");
  return { ...lease, heartbeat_at: at, status: "active" };
}
export function cancelLease(lease: StarsRunnerLease): StarsRunnerLease {
  if (lease.status === "completed" || lease.status === "cancelled") return lease;
  return { ...lease, status: "cancelled" };
}

/** Move an unfinished task between runners. Exactly one lease stays active for
 * the task: the source lease is marked cancelled and the target lease must not
 * double-book it. The checkpoint is copied verbatim, but any locally attached
 * device handles, credentials or environment payloads are stripped — they never
 * travel with a checkpoint to another runner. */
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
  if (input.target.status !== "requested") throw new StarsRunnerConflict("DOUBLE_LEASE");
  const active = input.active.filter((lease) => lease.status === "active");
  if (
    active.some(
      (lease) => lease.task_id === input.source.task_id && lease.lease_id !== input.source.lease_id
    )
  )
    throw new StarsRunnerConflict("DOUBLE_LEASE");
  if (active.some((lease) => lease.lease_id === input.target.lease_id))
    throw new StarsRunnerConflict("DOUBLE_LEASE");
  const source: StarsRunnerLease = { ...input.source, status: "cancelled" };
  const target: StarsRunnerLease = { ...input.target, status: "active" };
  const checkpoint = input.checkpoint
    ? (Object.fromEntries(
        Object.entries(input.checkpoint).filter(
          ([key]) =>
            ![
              "device_handle",
              "credentials",
              "secrets",
              "environment_payload",
              "access_token"
            ].includes(key)
        )
      ) as Record<string, unknown>)
    : null;
  return { source, target, checkpoint };
}
