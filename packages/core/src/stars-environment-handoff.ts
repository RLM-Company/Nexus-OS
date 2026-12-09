/** Cross-environment handoff for Stars runners (PC → cloud and cloud → PC).

 * This is a pure state machine: it never contacts a device, runner or provider.
 * A real adapter must supply the signed artifacts and the authorization result;
 * the state machine only enforces that a transfer is safe. Design guarantees:
 *  - exactly one active lease per task after transfer;
 *  - input versions, ready files and unfinished operations travel explicitly;
 *  - the target lease is NEW and permissions are rechecked on the target;
 *  - an unknown external effect blocks continuation until reconciled;
 *  - device handles, secrets and credentials never cross the boundary.
 */
import type { StarsRunnerKind, StarsRunnerLease } from "./stars-runner-boundary.js";

export type StarsFileRef = {
  name: string;
  sha256: string;
  bytes: number;
};

export type StarsExternalEffect = {
  operation_id: string;
  status: "unknown" | "verified_done" | "verified_not_done";
};

export type StarsEnvironmentHandoff = {
  format: "kosmora.stars-environment-handoff.v1";
  task_id: string;
  from: StarsRunnerKind;
  to: StarsRunnerKind;
  source_lease_id: string;
  target_lease_id: string;
  /** Exact versions of every input the task consumed on the source. */
  input_versions: Record<string, string>;
  /** Files already produced and verified on the source (content-addressed). */
  ready_files: StarsFileRef[];
  /** Operations that may still be in flight on the source. */
  unfinished_operations: string[];
  /** Latest durable checkpoint produced by the source. Null means restart. */
  checkpoint: string | null;
  /** External effects started by the source, to be verified before continuing. */
  external_effects: StarsExternalEffect[];
  /** Permission check performed on the target before issuing the lease. */
  permission_check: "granted" | "denied";
  created_at: string;
};

export class StarsHandoffConflict extends Error {
  constructor(
    readonly code:
      | "INVALID_HANDOFF"
      | "DOUBLE_LEASE"
      | "PERMISSION_DENIED"
      | "UNKNOWN_EXTERNAL_EFFECT"
      | "CHECKSUM_MISMATCH"
  ) {
    super(code);
  }
}

function validateReadyFiles(files: StarsFileRef[]): void {
  if (
    new Set(files.map((file) => file.name)).size !== files.length ||
    files.some(
      (file) =>
        !/^[a-zA-Z0-9_.-]{1,120}$/.test(file.name) ||
        file.name === "." ||
        file.name === ".." ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        !Number.isSafeInteger(file.bytes) ||
        file.bytes < 0
    )
  )
    throw new StarsHandoffConflict("CHECKSUM_MISMATCH");
}

/** Verify that a handoff can be issued: no two active leases, target permissions
 * rechecked, all ready files content-addressed, and every external effect
 * already reconciled. The source lease is cancelled only on success. */
export function verifyEnvironmentHandoff(input: {
  handoff: StarsEnvironmentHandoff;
  source: StarsRunnerLease;
  target: StarsRunnerLease;
  active: StarsRunnerLease[];
}): { source: StarsRunnerLease; target: StarsRunnerLease } {
  const { handoff, source, target, active } = input;
  if (
    handoff.format !== "kosmora.stars-environment-handoff.v1" ||
    handoff.task_id !== source.task_id ||
    handoff.task_id !== target.task_id ||
    handoff.source_lease_id !== source.lease_id ||
    handoff.target_lease_id !== target.lease_id ||
    source.lease_id === target.lease_id ||
    handoff.from === handoff.to ||
    !Object.keys(handoff.input_versions).length
  )
    throw new StarsHandoffConflict("INVALID_HANDOFF");
  if (
    source.status !== "active" ||
    target.status !== "requested" ||
    source.runner !== handoff.from ||
    target.runner !== handoff.to
  )
    throw new StarsHandoffConflict("DOUBLE_LEASE");
  const activeSameTask = active.filter(
    (lease) => lease.status === "active" && lease.task_id === handoff.task_id
  );
  if (activeSameTask.length !== 1 || activeSameTask[0]?.lease_id !== source.lease_id)
    throw new StarsHandoffConflict("DOUBLE_LEASE");
  if (handoff.permission_check !== "granted") throw new StarsHandoffConflict("PERMISSION_DENIED");
  if (
    handoff.external_effects.some(
      (effect) => effect.status !== "verified_done" && effect.status !== "verified_not_done"
    )
  )
    throw new StarsHandoffConflict("UNKNOWN_EXTERNAL_EFFECT");
  validateReadyFiles(handoff.ready_files);
  return {
    source: { ...source, status: "cancelled" },
    target: { ...target, status: "active" }
  };
}

/** Reconcile an unknown external effect. Only a verified outcome permits
 * resuming the operation; verification never replays the effect itself. */
export function reconcileExternalEffect(
  handoff: StarsEnvironmentHandoff,
  operationId: string,
  result: "verified_done" | "verified_not_done"
): StarsEnvironmentHandoff {
  if (!handoff.external_effects.some((effect) => effect.operation_id === operationId))
    throw new StarsHandoffConflict("INVALID_HANDOFF");
  return {
    ...handoff,
    external_effects: handoff.external_effects.map((effect) =>
      effect.operation_id === operationId ? { ...effect, status: result } : effect
    )
  };
}

/** Files produced after the handoff on the target extend the ready set; the
 * source set is never overwritten. Duplicate names with different hashes are
 * refused so a stale artifact cannot be relabelled. */
export function mergeReadyFiles(
  handoff: StarsEnvironmentHandoff,
  produced: StarsFileRef[]
): StarsEnvironmentHandoff {
  validateReadyFiles(handoff.ready_files);
  validateReadyFiles(produced);
  const ready = [...handoff.ready_files];
  for (const file of produced) {
    const existing = ready.find((item) => item.name === file.name);
    if (existing) {
      if (existing.sha256 !== file.sha256 || existing.bytes !== file.bytes)
        throw new StarsHandoffConflict("CHECKSUM_MISMATCH");
      continue;
    }
    ready.push(file);
  }
  return { ...handoff, ready_files: ready };
}
