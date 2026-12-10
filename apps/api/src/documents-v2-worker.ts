import {
  DocumentJobStore,
  DocumentPageStore,
  type DocumentJobClaim,
  type DocumentSourceScope
} from "@cosmora/db";

/** The caller must supply an isolated reader that honors cancellation and drains all child work. */
export type IsolatedDocumentReader = (
  claim: DocumentJobClaim,
  signal: AbortSignal
) => Promise<void>;
export class UnconfirmedReaderCleanup extends Error {
  constructor() {
    super("READER_CLEANUP_UNCONFIRMED");
  }
}

type Active = { claim: DocumentJobClaim; controller: AbortController; done: Promise<void> };

export class DocumentsV2Worker {
  private readonly active = new Map<string, Active>();
  private stopped = false;
  constructor(
    private readonly jobs: DocumentJobStore,
    private readonly pages: DocumentPageStore,
    private readonly reader: IsolatedDocumentReader
  ) {}
  enqueue(scope: DocumentSourceScope, id: string) {
    if (this.stopped) throw Error("READER_STOPPED");
    return this.jobs.enqueue(scope, id);
  }
  get(scope: DocumentSourceScope, id: string) {
    return this.jobs.get(scope, id);
  }
  cancel(scope: DocumentSourceScope, id: string) {
    const job = this.jobs.cancel(scope, id);
    this.active.get(id)?.controller.abort();
    return job;
  }
  /** Pull one durable job. No implicit timer, provider dispatch or startup recovery. */
  async runNext(): Promise<boolean> {
    if (this.stopped) return false;
    const claim = this.jobs.claim();
    if (!claim) return false;
    const controller = new AbortController();
    const done = Promise.resolve().then(async () => {
      const poll = setInterval(() => {
        if (this.jobs.cancellationRequested(claim)) controller.abort();
      }, 250);
      let result: "done" | "failed" | "cancelled" = "failed";
      let cleanupConfirmed = true;
      try {
        controller.signal.throwIfAborted();
        await this.reader(claim, controller.signal);
        controller.signal.throwIfAborted();
        const coverage = this.pages.coverage(claim.scope, claim.source_id);
        if (coverage.pages.some((page) => page.state === "pending"))
          throw Error("INCOMPLETE_EXTRACTION");
        result = "done";
      } catch (error) {
        if (error instanceof UnconfirmedReaderCleanup) cleanupConfirmed = false;
        if (controller.signal.aborted) result = "cancelled";
      } finally {
        clearInterval(poll);
        try {
          if (cleanupConfirmed) this.jobs.finish(claim, result);
        } finally {
          this.active.delete(claim.source_id);
        }
      }
    });
    this.active.set(claim.source_id, { claim, controller, done });
    await done;
    return true;
  }
  /** Called after the existing privacy lifecycle fence is raised. */
  async quiesce(owner: string): Promise<void> {
    const jobs = [...this.active.values()].filter((job) => job.claim.scope.owner_id === owner);
    for (const job of jobs) job.controller.abort();
    await Promise.all(jobs.map((job) => job.done));
    if (this.jobs.hasActiveOwner(owner)) throw new UnconfirmedReaderCleanup();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    const jobs = [...this.active.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.all(jobs.map((job) => job.done));
  }
}
