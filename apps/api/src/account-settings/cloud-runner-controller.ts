import type { CloudComputeAdmission } from "./cloud-compute-admission.js";

type Request = Parameters<CloudComputeAdmission["reserve"]>[0];
type Allocation = Request & { expires_at: string };
type Receipt = { owner: string; lease_id: string; stopped: true; evidence_sha256: string };

/** Trusted host boundary. A production implementation must enforce hard
 * CPU/RAM/GPU/time limits, isolate the workload and verify stop evidence.
 * No production adapter is registered by this module. */
export interface CloudRunnerAdapter {
  start(allocation: Readonly<Allocation>): Promise<void>;
  /** Must fence this lease permanently at the host, including late starts.
   * A transient not-found result is not a termination receipt. */
  verifyStopped(owner: string, lease: string): Promise<Receipt | null>;
}

export class CloudRunnerController {
  constructor(
    private readonly admission: CloudComputeAdmission,
    private readonly adapter: CloudRunnerAdapter,
    private readonly canDispatch: (owner: string) => boolean,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  async dispatch(request: Request) {
    const input = Object.freeze({ ...request });
    if (!this.canDispatch(input.owner)) throw Error("CLOUD_DISPATCH_DENIED");
    const reserved = this.admission.reserve(input, this.now());
    if (!this.canDispatch(input.owner)) throw Error("CLOUD_DISPATCH_DENIED");
    this.admission.claimDispatch(input.owner, input.lease_id, this.now());
    // An exception or process crash here never refunds the allocation or
    // permits another start. Reconciliation is independent of dispatch.
    await this.adapter.start(Object.freeze({ ...input, expires_at: reserved.expires_at }));
    return { lease_id: input.lease_id, start_acknowledged: true, termination_verified: false };
  }

  async reconcileStopped(owner: string, lease: string): Promise<boolean> {
    const receipt = await this.adapter.verifyStopped(owner, lease);
    if (
      !receipt ||
      receipt.owner !== owner ||
      receipt.lease_id !== lease ||
      receipt.stopped !== true
    )
      return false;
    this.admission.recordVerifiedStop(owner, lease, receipt.evidence_sha256, this.now());
    return true;
  }
}
