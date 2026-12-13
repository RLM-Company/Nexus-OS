import type { DatabaseSync } from "node:sqlite";
import { entitlementCloud, type EntitlementPolicy } from "./entitlements.js";

type Capacity = { cpu_millis: number; memory_mib: number; gpus: number; concurrent: number };
type Request = Omit<Capacity, "concurrent"> & {
  owner: string;
  lease_id: string;
  duration_seconds: number;
};
const integer = (n: number, min: number, max: number) =>
  Number.isSafeInteger(n) && n >= min && n <= max;
const identifier = (value: string) =>
  typeof value === "string" && /^[A-Za-z0-9:_-]{1,128}$/u.test(value);
const timestamp = (value: string) => {
  if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    throw Error("CLOUD_INVALID_TIME");
  return value;
};

/** Internal accounting boundary, NOT a runner. No network calls or public
 * grant endpoint. A real adapter must verify isolation, termination and
 * a hard resource/time ceiling before it can use this reservation.
 * All callers for one physical pool must share the same ledger and cap.
 */
export class CloudComputeAdmission {
  private readonly pool: Capacity;
  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly policy: EntitlementPolicy | null,
    pool: Capacity
  ) {
    if (
      !integer(pool.cpu_millis, 1, 256000) ||
      !integer(pool.memory_mib, 1, 1048576) ||
      !integer(pool.gpus, 0, 64) ||
      !integer(pool.concurrent, 1, 256)
    )
      throw Error("CLOUD_INVALID_POOL");
    this.pool = { ...pool };
  }

  reserve(input: Request, time = new Date().toISOString()) {
    timestamp(time);
    if (
      !identifier(input.owner) ||
      !identifier(input.lease_id) ||
      !integer(input.cpu_millis, 1, 256000) ||
      !integer(input.memory_mib, 1, 1048576) ||
      !integer(input.gpus, 0, 64) ||
      !integer(input.duration_seconds, 1, 86400)
    )
      throw Error("CLOUD_INVALID_REQUEST");
    const cpu = input.cpu_millis * input.duration_seconds;
    const gpu = input.gpus * input.duration_seconds;
    const expiry = new Date(Date.parse(time) + input.duration_seconds * 1000).toISOString();
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      if (
        this.sqlite
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
          )
          .get(input.owner)
      )
        throw Error("CLOUD_OWNER_FENCED");
      if (
        this.sqlite
          .prepare("SELECT 1 FROM kosmora_cloud_compute_admissions WHERE lease_id=?")
          .get(input.lease_id)
      )
        throw Error("CLOUD_LEASE_ALREADY_ADMITTED");
      const plan = entitlementCloud(this.sqlite, input.owner, this.policy, time);
      if (
        !plan ||
        input.cpu_millis > plan.max_cpu_millis ||
        input.memory_mib > plan.max_memory_mib ||
        input.gpus > plan.max_gpus ||
        input.duration_seconds > plan.max_duration_seconds
      )
        throw Error("CLOUD_PLAN_LIMIT");
      const live = this.sqlite
        .prepare(
          `SELECT COUNT(*) AS concurrent, COALESCE(SUM(cpu_millis),0) AS cpu_millis,
           COALESCE(SUM(memory_mib),0) AS memory_mib, COALESCE(SUM(gpus),0) AS gpus,
           COALESCE(SUM(CASE WHEN owner_id=? THEN 1 ELSE 0 END),0) AS owner_concurrent
           FROM kosmora_cloud_compute_admissions WHERE state<>'stopped'`
        )
        .get(input.owner) as Capacity & { owner_concurrent: number };
      if (live.owner_concurrent >= plan.max_concurrent) throw Error("CLOUD_PLAN_LIMIT");
      if (
        live.concurrent >= this.pool.concurrent ||
        live.cpu_millis + input.cpu_millis > this.pool.cpu_millis ||
        live.memory_mib + input.memory_mib > this.pool.memory_mib ||
        live.gpus + input.gpus > this.pool.gpus
      )
        throw Error("CLOUD_POOL_LIMIT");
      const month = time.slice(0, 7);
      const usage = this.sqlite
        .prepare(
          `SELECT COALESCE(SUM(cpu_millis_seconds),0) AS cpu,
           COALESCE(SUM(gpu_seconds),0) AS gpu FROM kosmora_cloud_compute_admissions
           WHERE owner_id=? AND month_utc=?`
        )
        .get(input.owner, month) as { cpu: number; gpu: number };
      if (
        !Number.isSafeInteger(usage.cpu + cpu) ||
        !Number.isSafeInteger(usage.gpu + gpu) ||
        usage.cpu + cpu > plan.monthly_cpu_millis_seconds ||
        usage.gpu + gpu > plan.monthly_gpu_seconds
      )
        throw Error("CLOUD_MONTHLY_LIMIT");
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_cloud_compute_admissions
           (lease_id,owner_id,cpu_millis,memory_mib,gpus,duration_seconds,cpu_millis_seconds,
            gpu_seconds,month_utc,created_at,expires_at,state)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,'reserved')`
        )
        .run(
          input.lease_id,
          input.owner,
          input.cpu_millis,
          input.memory_mib,
          input.gpus,
          input.duration_seconds,
          cpu,
          gpu,
          month,
          time,
          expiry
        );
      this.sqlite.exec("COMMIT");
      return { lease_id: input.lease_id, expires_at: expiry, dispatch_authorized: false as const };
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  /** Durable one-shot claim, before any possible external effect.
   * The uncertain state continues to occupy capacity until a verified stop. */
  claimDispatch(owner: string, lease: string, time = new Date().toISOString()): void {
    timestamp(time);
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const row = this.sqlite
        .prepare(
          `SELECT cpu_millis,memory_mib,gpus,duration_seconds
           FROM kosmora_cloud_compute_admissions
           WHERE owner_id=? AND lease_id=? AND state='reserved' AND expires_at>?`
        )
        .get(owner, lease, time);
      const plan = entitlementCloud(this.sqlite, owner, this.policy, time);
      if (
        !row ||
        !plan ||
        plan.max_concurrent < 1 ||
        Number(row.cpu_millis) > plan.max_cpu_millis ||
        Number(row.memory_mib) > plan.max_memory_mib ||
        Number(row.gpus) > plan.max_gpus ||
        Number(row.duration_seconds) > plan.max_duration_seconds ||
        this.sqlite
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
          )
          .get(owner)
      )
        throw Error("CLOUD_DISPATCH_DENIED");
      this.markUncertain(owner, lease);
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  markUncertain(owner: string, lease: string): void {
    const changed = this.sqlite
      .prepare(
        "UPDATE kosmora_cloud_compute_admissions SET state='uncertain' WHERE owner_id=? AND lease_id=? AND state='reserved'"
      )
      .run(owner, lease).changes;
    if (!changed) throw Error("CLOUD_LEASE_CONFLICT");
  }

  /** Only for a trusted future adapter after it independently proves the
   * allocation is terminated. A digest pins evidence, not its truth.
   * Expiry, timeout, process restart or browser request cannot release it.
   */
  recordVerifiedStop(
    owner: string,
    lease: string,
    digest: string,
    time = new Date().toISOString()
  ) {
    timestamp(time);
    if (!/^[a-f0-9]{64}$/u.test(digest)) throw Error("CLOUD_STOP_EVIDENCE_INVALID");
    const changed = this.sqlite
      .prepare(
        `UPDATE kosmora_cloud_compute_admissions SET state='stopped',stop_evidence_sha256=?,stopped_at=?
         WHERE owner_id=? AND lease_id=? AND state<>'stopped' AND created_at<=?`
      )
      .run(digest, time, owner, lease, time).changes;
    if (!changed) throw Error("CLOUD_LEASE_CONFLICT");
  }
}
