import { collectStarsWatch } from "./stars-watch.js";
import type { FastifyBaseLogger } from "fastify";
import type {
  AutomationStore,
  GeneralChatStore,
  ScheduledDispatchStore,
  StarsMissionStore,
  StarsOrgStore,
  WorkDagStore
} from "@cosmora/db";
import { canProposeOrganizationInitiative } from "@cosmora/core";
import { dispatchScheduledChat } from "./scheduled-chat-dispatch.js";
import { dispatchScheduledStars } from "./scheduled-stars-dispatch.js";
import { tickStarsAutomation } from "./stars-automation-ticker.js";
import type { AutomationRunner } from "./automation-runner.js";
import type { ManagerWorkCoordinator } from "./manager-work-coordinator.js";

export interface AutomationSchedulerOptions {
  store: AutomationStore;
  runner: AutomationRunner;
  coordinator: ManagerWorkCoordinator;
  scheduledStars?: { schedules: ScheduledDispatchStore; missions: StarsMissionStore };
  organizationInitiatives?: StarsOrgStore;
  scheduledChats?: {
    schedules: ScheduledDispatchStore;
    chats: GeneralChatStore;
    stopped: () => boolean;
  };
  externalTick?: (now: string) => Promise<void>;
  /** #06 Stars automation: cheap per-tick mission checks through the canonical
   * scheduler. Discover new owners on each tick unless explicitly scoped. */
  starsAutomation?: {
    missions: StarsMissionStore;
    ownerIds?: readonly string[];
    dag?: Pick<WorkDagStore, "get">;
  };
  logger?: Pick<FastifyBaseLogger, "info" | "warn" | "error">;
  /** Server tick cadence in ms. 0 disables the timer entirely. */
  intervalMs?: number;
  /** Lease owner label for claims made by this process. Distinct per process,
   * so two server instances can work the same queue safely via CAS. */
  leaseOwner?: string;
  now?: () => string;
}

export type AutomationTickSummary = {
  collected: number;
  started: number;
  resumed: number;
  recovered: number;
  errors: string[];
};

const positive = (value: number | undefined, fallback: number): number =>
  Number.isInteger(value) && (value as number) > 0 ? (value as number) : fallback;

const asMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

/**
 * Managed server-side automation cycle. One periodic tick per server: due
 * schedule → saved run → WorkDAG → result. Reuses the AutomationRunner
 * (occurrence-key dedupe, confirmation gate, CAS lease) and the canonical
 * `run_plan` paid-operation gate; no competing scheduler or queue, and Stars
 * consumes this same mechanism. Stops cleanly on shutdown; a repeated tick or
 * a restarted process never duplicates work.
 */
export class AutomationScheduler {
  readonly #store: AutomationStore;
  readonly #externalTick: AutomationSchedulerOptions["externalTick"];
  readonly #scheduledChats: AutomationSchedulerOptions["scheduledChats"];
  readonly #scheduledStars: AutomationSchedulerOptions["scheduledStars"];
  readonly #organizationInitiatives: AutomationSchedulerOptions["organizationInitiatives"];
  readonly #starsAutomation: AutomationSchedulerOptions["starsAutomation"];
  readonly #runner: AutomationRunner;
  readonly #coordinator: ManagerWorkCoordinator;
  readonly #logger: Pick<FastifyBaseLogger, "info" | "warn" | "error"> | undefined;
  readonly #intervalMs: number;
  readonly #leaseOwner: string;
  readonly #now: () => string;
  #timer: ReturnType<typeof setInterval> | null = null;
  #ticking = false;
  #inflight: Promise<void> | null = null;
  #stopped = true;
  #ticksStarted = 0;
  #ticksFinished = 0;
  #overlapSkipped = 0;
  #failedTicks = 0;
  #lastDurationMs: number | null = null;

  constructor(options: AutomationSchedulerOptions) {
    this.#store = options.store;
    this.#scheduledStars = options.scheduledStars;
    this.#scheduledChats = options.scheduledChats;
    this.#externalTick = options.externalTick;
    this.#organizationInitiatives = options.organizationInitiatives;
    this.#starsAutomation = options.starsAutomation;
    this.#runner = options.runner;
    this.#coordinator = options.coordinator;
    this.#logger = options.logger;
    this.#intervalMs = options.intervalMs === 0 ? 0 : positive(options.intervalMs, 15_000);
    this.#leaseOwner = options.leaseOwner ?? `automation-loop-${process.pid}`;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  /** Start the periodic tick. Safe to call twice; 0 interval keeps it manual. */
  start(): void {
    if (!this.#stopped || this.#ticking || this.#intervalMs === 0) return;
    this.#stopped = false;
    this.#timer = setInterval(() => this.tickSafely(), this.#intervalMs);
    this.#timer.unref?.();
    this.#logger?.info(
      { interval_ms: this.#intervalMs, lease_owner: this.#leaseOwner },
      "Automation scheduler started"
    );
  }

  /** Stop the timer and wait for an in-flight tick to finish. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
    // Wait for the accepted observation directly, without a busy setImmediate loop.
    await this.#inflight;
    this.#logger?.info("Automation scheduler stopped");
  }

  /** One accepted timer tick, including its optional external observation. */
  tickSafely(): void {
    if (this.#stopped) return;
    if (this.#ticking) {
      this.#overlapSkipped++;
      return;
    }
    this.#ticking = true;
    this.#ticksStarted++;
    const started = performance.now();
    let failed = false;
    const finish = () => {
      this.#ticksFinished++;
      if (failed) this.#failedTicks++;
      this.#lastDurationMs = Math.max(0, performance.now() - started);
      this.#ticking = false;
      this.#inflight = null;
    };
    try {
      const summary = this.tick();
      failed = summary.errors.length > 0;
      if (summary.collected + summary.started + summary.resumed + summary.errors.length > 0)
        this.#logger?.info(summary, "Automation tick");
    } catch (cause) {
      failed = true;
      this.#logger?.error({ error: cause }, "Automation tick failed");
    }
    if (this.#externalTick) {
      const observe = this.#externalTick;
      // Normalize both a synchronous throw and a rejected promise. Never
      // restart or repeat an external operation as part of error handling.
      this.#inflight = Promise.resolve()
        .then(() => observe(this.#now()))
        .catch((cause: unknown) => {
          failed = true;
          this.#logger?.error({ error: cause }, "Scheduled external observation failed");
        })
        .finally(finish);
    } else finish();
  }

  /** Process-local operational counters, not a financial or execution ledger.
   * No prompts, owner IDs, URLs, exception text or per-task dimensions. */
  diagnostics() {
    return {
      ticks_started: this.#ticksStarted,
      ticks_finished: this.#ticksFinished,
      overlap_skipped: this.#overlapSkipped,
      failed_ticks: this.#failedTicks,
      last_duration_ms: this.#lastDurationMs,
      in_flight: this.#ticking
    };
  }

  /**
   * One idempotent server tick: recover crashed leases, collect due schedules,
   * start queued runs, reconcile running ones. Occurrence-key dedupe and CAS
   * claims make repeated ticks and repeated events no-ops.
   */
  tick(): AutomationTickSummary {
    const summary: AutomationTickSummary = {
      collected: 0,
      started: 0,
      resumed: 0,
      recovered: 0,
      errors: []
    };
    const record = (cause: unknown, context: string): void => {
      summary.errors.push(`${context}: ${asMessage(cause)}`);
    };

    // 1. Return runs whose worker crashed (expired lease) to the queue. Only
    // owners of stale runs are touched; fences are re-checked on claim.
    const stale = this.#store.listRunsWithExpiredLeases();
    const staleOwners = new Set(stale.map((run) => run.owner_id));
    for (const owner of staleOwners) {
      try {
        summary.recovered += this.#runner.recover(owner).length;
      } catch (cause) {
        record(cause, `recover ${owner}`);
      }
    }

    // 2. Collect due schedule occurrences. enqueue dedupes by
    // (owner, occurrence_key), so two ticks or two workers stay single.
    for (const trigger of this.#store.listDueScheduleTriggers()) {
      try {
        const run = this.#runner.collectSchedule(trigger.owner_id, trigger.id, "system");
        if (run) summary.collected += 1;
      } catch (cause) {
        record(cause, `collect ${trigger.owner_id}/${trigger.id}`);
      }
    }

    if (this.#scheduledChats) {
      const { schedules, chats, stopped } = this.#scheduledChats;
      const now = this.#now();
      if (!stopped()) {
        for (const item of schedules.dueAutomatic(now)) {
          try {
            if (dispatchScheduledChat(schedules, chats, item, now, stopped)) summary.collected++;
          } catch (cause) {
            record(cause, `scheduled chat ${item.id}`);
          }
        }
      }
    }

    if (this.#scheduledStars) {
      const { schedules, missions } = this.#scheduledStars;
      const now = this.#now();
      for (const item of schedules.dueTeamTasks(now)) {
        try {
          if (dispatchScheduledStars(schedules, missions, item, now)) summary.collected++;
        } catch (cause) {
          record(cause, `scheduled Stars ${item.id}`);
        }
      }
    }

    if (this.#organizationInitiatives) {
      try {
        summary.collected += this.#organizationInitiatives.collectProactiveRules(
          this.#now(),
          canProposeOrganizationInitiative
        );
        summary.started += this.#coordinator.dag.advanceScheduledInitiatives(
          this.#organizationInitiatives,
          this.#now()
        );
        summary.started += this.#coordinator.dag.advanceAutonomousCycles(
          this.#organizationInitiatives,
          this.#now()
        );
      } catch (cause) {
        record(cause, "Organization initiatives");
      }
      try {
        if (!this.#scheduledChats?.stopped())
          summary.collected += collectStarsWatch(this.#organizationInitiatives, this.#now(), () =>
            record(new Error("STARS_WATCH_COLLECTION_FAILED"), "Stars watch")
          );
      } catch (cause) {
        record(cause, "Stars watch");
      }
    }

    if (this.#organizationInitiatives) {
      try {
        summary.started += this.#coordinator.dag.advanceMeetingRounds(
          this.#organizationInitiatives,
          this.#now()
        );
      } catch (cause) {
        record(cause, "Organization meeting rounds");
      }
    }

    if (this.#starsAutomation) {
      const { missions, ownerIds, dag } = this.#starsAutomation;
      try {
        const results = tickStarsAutomation(
          missions,
          ownerIds ?? missions.listActiveOwnerIds(),
          this.#now(),
          dag
        );
        for (const result of results) if (result.applied) summary.collected++;
      } catch (cause) {
        record(cause, "Stars automation tick");
      }
    }

    // 3. Start queued runs (claim → confirmation gate → plan) and reconcile
    // running ones against the authoritative Work DAG.
    for (const run of this.#store.listActiveRuns()) {
      try {
        if (run.status === "running") {
          if (!run.dag_id) continue;
          const reconciled = this.#runner.reconcile(run.owner_id, run.id, "system");
          if (reconciled.status !== run.status) summary.resumed += 1;
          continue;
        }
        const result = this.#runner.start(run.owner_id, run.id, "system", this.#leaseOwner);
        summary.started += 1;
        void result;
      } catch (cause) {
        if (cause instanceof Error && cause.message === "RUN_NOT_CLAIMABLE") continue;
        record(cause, `run ${run.owner_id}/${run.id}`);
      }
    }
    return summary;
  }

  /** Observation surface for tests and status endpoints. */
  get leaseOwner(): string {
    return this.#leaseOwner;
  }

  get running(): boolean {
    return !this.#stopped;
  }

  get coordinator(): ManagerWorkCoordinator {
    return this.#coordinator;
  }

  get nowIso(): string {
    return this.#now();
  }
}
