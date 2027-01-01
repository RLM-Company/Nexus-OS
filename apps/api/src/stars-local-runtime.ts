import { createHash, randomUUID } from "node:crypto";
import type { ComputerAction } from "@cosmora/contracts";

/**
 * Stars local-runtime adapter (delivery 04, 2026-12-08).
 *
 * Owns ONLY the Stars side of the device boundary: who (mission/node/agent)
 * asked for an action, in which order, with which holder/generation, which
 * observation was fresh when the action was proposed, and what evidence came
 * back. The real device lease, native cursor and ComputerControlService remain
 * the enforcement layers; this module never opens a socket or moves a cursor.
 *
 * Every action carries provenance from a Stars mission node. A developer's
 * manual command cannot masquerade as a Stars action because an action must be
 * enqueued with a mission digest computed from the server-owned node goal and
 * agent id, plus a fresh observation token.
 */

export type StarsExecutorKind = "browser" | "computer" | "work" | "koscode";
export type StarsExecutorMode = "real" | "fixture" | "unavailable";

export type StarsObservation = {
  observation_hash: string;
  observed_at: string;
  source: "desktop-bridge" | "computer-session" | "workspace" | "fixture";
  summary: string;
};

export type StarsActionRequest = {
  mission_id: string;
  node_id: string;
  agent_id: string;
  kind: StarsExecutorKind;
  action: ComputerAction | { kind: string; [key: string]: unknown };
  mission_digest: string;
  observation: StarsObservation;
  expected_holder?: string;
  request_id?: string;
};

export type StarsActionReceipt = {
  request_id: string;
  holder: string;
  generation: number;
  mission_id: string;
  node_id: string;
  agent_id: string;
  mission_digest: string;
  observation_hash: string;
  action_hash: string;
  status: "executed" | "rejected" | "cancelled" | "uncertain";
  evidence: Record<string, unknown> | null;
  error?: string;
  at: string;
};

export type StarsActionExecutor = {
  mode: StarsExecutorMode;
  execute(
    request: StarsActionRequest,
    receipt: Omit<StarsActionReceipt, "status" | "evidence" | "error" | "at">
  ): Promise<{ status: "executed" | "uncertain"; evidence: Record<string, unknown> }>;
};

const OBSERVATION_MAX_AGE_MS = 120_000;
const QUEUE_LIMIT = 64;
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const kindOf = (action: unknown): string => {
  if (!action || typeof action !== "object" || Array.isArray(action)) return "";
  const kind = (action as { kind?: unknown }).kind;
  return typeof kind === "string" ? kind : "";
};
const ID = /^[A-Za-z0-9_-]{1,128}$/u;
const HOLDER = /^[A-Za-z0-9_:-]{1,200}$/u;

export function starsMissionDigest(input: {
  mission_id: string;
  node_id: string;
  agent_id: string;
  goal: string;
}): string {
  for (const value of [input.mission_id, input.node_id, input.agent_id])
    if (!ID.test(value)) throw Error("STARS_RUNTIME_INVALID_ID");
  return hash(["stars-node-v1", input.mission_id, input.node_id, input.agent_id, input.goal]);
}

export class StarsLocalRuntimeError extends Error {
  constructor(
    readonly code: string,
    readonly status = 409
  ) {
    super(code);
  }
}

type Entry = {
  request: StarsActionRequest;
  holder: string;
  generation: number;
  native: boolean;
  enqueued_at: number;
  resolve: (receipt: StarsActionReceipt) => void;
};

const NATIVE_KINDS = new Set([
  "open_app",
  "open_url",
  "open_file",
  "focus",
  "hover",
  "click",
  "click_at",
  "type_text",
  "press",
  "scroll",
  "drag",
  "browser_click",
  "browser_click_at",
  "browser_fill",
  "browser_key",
  "browser_scroll",
  "browser_upload"
]);

/**
 * One Stars action queue. Native input actions are globally serialized with a
 * holder/generation lease; independent DOM/file/koscode actions for different
 * holders run in parallel. A transfer or revocation bumps the generation so
 * late responses from the previous holder cannot be applied.
 */
export class StarsLocalRuntime {
  private readonly waiting = new Map<string, StarsActionRequest>();
  private taskKey(request: StarsActionRequest) {
    return JSON.stringify([request.mission_id, request.node_id, request.agent_id]);
  }
  private readonly queue: Entry[] = [];
  private readonly active = new Set<Entry>();
  private generation = 0;
  private holder: string | null = null;
  private stopped = false;
  private readonly receipts = new Map<string, StarsActionReceipt>();

  constructor(
    private readonly executor: StarsActionExecutor,
    private readonly now: () => number = Date.now
  ) {}

  state() {
    return {
      executor: this.executor.mode,
      holder: this.holder,
      generation: this.generation,
      awaiting_user: Array.from(this.waiting.values(), (r) => r.request_id),
      queued: this.queue.length,
      active: [...this.active].map((entry) => entry.request.request_id),
      stopped: this.stopped
    };
  }

  revoke(holder?: string): { cancelled: number; generation: number } {
    this.generation += 1;
    const target = holder ?? (this.stopped ? null : this.holder);
    let cancelled = 0;
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      const entry = this.queue[i]!;
      if (target && entry.holder !== target) continue;
      this.queue.splice(i, 1);
      cancelled += 1;
      this.settleRevoked(entry, "cancelled", "STARS_LEASE_REVOKED");
    }
    for (const entry of [...this.active]) {
      if (target && entry.holder !== target) continue;
      if (this.receipts.has(entry.request.request_id!)) continue;
      // Retain the active slot until the transport actually settles.
      cancelled += 1;
      this.settleRevoked(entry, "uncertain", "STARS_LEASE_REVOKED");
    }
    for (const entry of this.queue) entry.generation = this.generation;
    if (!target || this.holder === target) this.holder = null;
    this.pump();
    return { cancelled, generation: this.generation };
  }

  transfer(toHolder: string, fromHolder?: string): { generation: number; queued: number } {
    if (!HOLDER.test(toHolder)) throw new StarsLocalRuntimeError("STARS_RUNTIME_INVALID_ID", 400);
    if (fromHolder && this.holder && this.holder !== fromHolder)
      throw new StarsLocalRuntimeError("STARS_LEASE_HOLDER_MISMATCH");
    fromHolder ??= this.holder ?? undefined;
    this.generation += 1;
    const kept = this.queue.filter((entry) => !fromHolder || entry.holder !== fromHolder);
    const dropped = this.queue.filter((entry) => fromHolder && entry.holder === fromHolder);
    this.queue.length = 0;
    this.queue.push(...kept);
    for (const entry of kept) entry.generation = this.generation;
    for (const entry of dropped) this.settleRevoked(entry, "cancelled", "STARS_LEASE_TRANSFERRED");
    for (const entry of this.active) {
      const alreadySettled = this.receipts.has(entry.request.request_id!);
      if (fromHolder && entry.holder === fromHolder && !alreadySettled)
        this.settleRevoked(entry, "uncertain", "STARS_LEASE_TRANSFERRED");
    }
    // Reserve the next slot even while the old transport drains. pump()
    // still waits for the active native action to settle before starting it.
    this.holder = toHolder;
    this.pump();
    return { generation: this.generation, queued: this.queue.length };
  }

  stop(): void {
    this.waiting.clear();
    this.stopped = true;
    this.revoke();
  }

  enqueue(request: StarsActionRequest, authorizedDigest: string): Promise<StarsActionReceipt> {
    return this.submit(request, authorizedDigest);
  }

  // Local owner confirmation only. Never requeue the old action or its dependants.
  resumeRead(blockedId: string, request: StarsActionRequest, authorizedDigest: string) {
    return this.submit(request, authorizedDigest, blockedId);
  }

  private submit(
    request: StarsActionRequest,
    authorizedDigest: string,
    blockedId?: string
  ): Promise<StarsActionReceipt> {
    if (this.stopped) throw new StarsLocalRuntimeError("STARS_RUNTIME_STOPPED", 409);
    if (
      !ID.test(request.mission_id) ||
      !ID.test(request.node_id) ||
      !ID.test(request.agent_id) ||
      !ID.test(request.request_id ?? "")
    )
      throw new StarsLocalRuntimeError("STARS_RUNTIME_INVALID_ID", 400);
    if (!authorizedDigest || authorizedDigest !== request.mission_digest)
      throw new StarsLocalRuntimeError("STARS_MISSION_DIGEST_MISMATCH", 403);
    if (!/^[A-Za-z0-9_-]{16,128}$/u.test(request.observation.observation_hash))
      throw new StarsLocalRuntimeError("STARS_OBSERVATION_INVALID", 400);
    if (
      !Number.isFinite(Date.parse(request.observation.observed_at)) ||
      this.now() - Date.parse(request.observation.observed_at) > OBSERVATION_MAX_AGE_MS
    )
      throw new StarsLocalRuntimeError("STARS_OBSERVATION_STALE", 409);
    const requestId = request.request_id ?? randomUUID();
    const known = this.receipts.get(requestId);
    if (known) {
      if (
        known.mission_id !== request.mission_id ||
        known.node_id !== request.node_id ||
        known.agent_id !== request.agent_id ||
        known.mission_digest !== request.mission_digest ||
        known.observation_hash !== request.observation.observation_hash ||
        known.action_hash !== hash(request.action)
      )
        throw new StarsLocalRuntimeError("STARS_REQUEST_CONFLICT", 409);
      return Promise.resolve(known);
    }
    if ([...this.queue, ...this.active].some((entry) => entry.request.request_id === requestId))
      throw new StarsLocalRuntimeError("STARS_REQUEST_IN_FLIGHT", 409);
    if (this.queue.length >= QUEUE_LIMIT) throw new StarsLocalRuntimeError("STARS_QUEUE_FULL", 429);
    const holder = `stars-agent:${request.node_id}:${request.agent_id}`;
    if (request.expected_holder && request.expected_holder !== holder)
      throw new StarsLocalRuntimeError("STARS_HOLDER_MISMATCH", 403);
    const native = request.kind === "computer" || NATIVE_KINDS.has(kindOf(request.action));
    const key = this.taskKey(request);
    const paused = this.waiting.get(key);
    if (paused || blockedId !== undefined) {
      if (
        !paused ||
        !blockedId ||
        paused.request_id !== blockedId ||
        request.kind !== "browser" ||
        request.mission_digest !== paused.mission_digest ||
        !["browser_read_text", "browser_find_text"].includes(kindOf(request.action)) ||
        request.observation.observation_hash === paused.observation.observation_hash ||
        Date.parse(request.observation.observed_at) <= Date.parse(paused.observation.observed_at)
      )
        throw new StarsLocalRuntimeError("STARS_HUMAN_REQUIRED", 409);
    }
    const copy = structuredClone({ ...request, request_id: requestId });
    this.waiting.delete(key);
    return new Promise<StarsActionReceipt>((resolve) => {
      this.queue.push({
        request: copy,
        holder,
        generation: this.generation,
        native,
        enqueued_at: this.now(),
        resolve
      });
      this.pump();
    });
  }

  private pump(): void {
    if (this.stopped) return;
    while (this.queue.length) {
      const index = this.queue.findIndex((entry) => {
        if (entry.native)
          return this.active.size === 0 && (!this.holder || this.holder === entry.holder);
        return ![...this.active].some((active) => active.holder === entry.holder);
      });
      if (index < 0) break;
      const entry = this.queue.splice(index, 1)[0]!;
      this.active.add(entry);
      if (entry.native) this.holder = entry.holder;
      void this.run(entry);
    }
  }

  private async run(entry: Entry): Promise<void> {
    try {
      if (entry.generation !== this.generation)
        throw new StarsLocalRuntimeError("STARS_LEASE_STALE", 409);
      if (entry.native && entry.holder !== this.holder)
        throw new StarsLocalRuntimeError("STARS_LEASE_STALE", 409);
      if (this.now() - Date.parse(entry.request.observation.observed_at) > OBSERVATION_MAX_AGE_MS)
        throw new StarsLocalRuntimeError("STARS_OBSERVATION_STALE");
      if (this.executor.mode === "unavailable")
        throw new StarsLocalRuntimeError("STARS_EXECUTOR_UNAVAILABLE", 503);
      const result = await this.executor.execute(entry.request, this.receiptBase(entry));
      this.finish(
        entry,
        this.receipt(entry, result.status, result.status === "executed" ? result.evidence : null)
      );
    } catch (error) {
      if (
        !this.stopped &&
        !this.receipts.has(entry.request.request_id!) &&
        entry.request.kind === "browser" &&
        error instanceof Error &&
        error.message === "BROWSER_HUMAN_REQUIRED"
      ) {
        const key = this.taskKey(entry.request);
        this.waiting.set(key, entry.request);
        for (let i = this.queue.length - 1; i >= 0; i--) {
          const next = this.queue[i]!;
          if (this.taskKey(next.request) !== key) continue;
          this.queue.splice(i, 1);
          this.settleRevoked(next, "cancelled", "STARS_OBSERVATION_STALE");
        }
      }
      const lost = error instanceof StarsLocalRuntimeError && error.code === "STARS_EXECUTOR_LOST";
      this.finish(
        entry,
        this.receipt(
          entry,
          lost ? "uncertain" : "rejected",
          null,
          error instanceof Error ? error.message.slice(0, 160) : "STARS_EXECUTOR_FAILED"
        )
      );
    }
  }

  private receiptBase(entry: Entry) {
    return {
      request_id: entry.request.request_id!,
      holder: entry.holder,
      generation: entry.generation,
      mission_id: entry.request.mission_id,
      node_id: entry.request.node_id,
      agent_id: entry.request.agent_id,
      mission_digest: entry.request.mission_digest,
      observation_hash: entry.request.observation.observation_hash,
      action_hash: hash(entry.request.action)
    };
  }

  private receipt(
    entry: Entry,
    status: StarsActionReceipt["status"],
    evidence: Record<string, unknown> | null,
    error?: string
  ): StarsActionReceipt {
    return {
      ...this.receiptBase(entry),
      status,
      evidence,
      ...(error ? { error } : {}),
      at: new Date(this.now()).toISOString()
    };
  }

  private settleRevoked(entry: Entry, status: "cancelled" | "uncertain", error: string): void {
    const receipt = this.receipt(entry, status, null, error);
    this.receipts.set(receipt.request_id, receipt);
    entry.resolve(receipt);
  }

  private finish(entry: Entry, receipt: StarsActionReceipt): void {
    this.active.delete(entry);
    if (entry.native && this.holder === entry.holder) this.holder = null;
    // A late response cannot overwrite a cancellation or an uncertain receipt.
    if (!this.receipts.has(receipt.request_id)) {
      this.receipts.set(receipt.request_id, receipt);
      entry.resolve(receipt);
    }
    this.pump();
  }
}

/** Honest fixture executor: performs no device/browser action, returns a
 * bounded observation-only receipt. Used to reproduce Stars lifecycle without
 * claiming a real tool ran. */
export const fixtureStarsExecutor: StarsActionExecutor = {
  mode: "fixture",
  execute(request, base) {
    return Promise.resolve({
      status: "executed" as const,
      evidence: {
        fixture: true,
        goal_verified: false,
        note: "No device action was performed; this receipt only proves Stars adapter wiring.",
        source: request.observation.source,
        action_kind: kindOf(request.action) || "unknown",
        ...base
      }
    });
  }
};

/** A real executor adapter must be supplied by the assigned device bridge. */
export function unavailableStarsExecutor(): StarsActionExecutor {
  return {
    mode: "unavailable",
    execute() {
      return Promise.reject(new StarsLocalRuntimeError("STARS_EXECUTOR_UNAVAILABLE", 503));
    }
  };
}
