import {
  tableAiEditPrompt,
  parseTableAiEditProposal,
  type TableAiEditInput
} from "@cosmora/contracts/data-table-ai-edit";
import type { GenerationPrompt } from "./documents-v2-generation-transport.js";
import { randomUUID } from "node:crypto";
import type { DocumentSourceScope } from "@cosmora/db";
import type { PrivacyAdapter } from "./account-settings/privacy/coordinator.js";
import type { DocumentGenerationTransport } from "./documents-v2-generation-transport.js";
import {
  tableGenerationPrompt,
  parseTableGenerationProposal,
  type TableGenerationInput
} from "@cosmora/contracts/data-table-generation";

export class TableGenerationError extends Error {
  constructor(
    readonly code:
      | "TABLE_GENERATION_DENIED"
      | "TABLE_GENERATION_BUSY"
      | "TABLE_GENERATION_INVALID"
      | "TABLE_GENERATION_FAILED"
      | "TABLE_GENERATION_CANCELLED"
  ) {
    super(code);
  }
}
/** Ephemeral proposals: never persist prompts/results or silently apply them. Accounting remains durable. */
export class TableGenerationService {
  private readonly active = new Map<
    string,
    { controller: AbortController; done: Promise<unknown> }
  >();
  private stopped = false;
  constructor(
    private readonly transport: DocumentGenerationTransport,
    private readonly epoch: (owner: string) => number,
    private readonly allowed: (scope: DocumentSourceScope) => boolean
  ) {}
  available(scope: DocumentSourceScope) {
    try {
      this.epoch(scope.owner_id);
      return !this.stopped && this.allowed(scope);
    } catch {
      return false;
    }
  }
  async generate(
    scope: DocumentSourceScope,
    input: TableGenerationInput,
    consent: boolean,
    requestSignal: AbortSignal
  ) {
    return this.run(
      scope,
      consent,
      requestSignal,
      () => tableGenerationPrompt(input),
      (raw) => parseTableGenerationProposal(raw, input)
    );
  }
  async edit(
    scope: DocumentSourceScope,
    input: TableAiEditInput,
    consent: boolean,
    requestSignal: AbortSignal
  ) {
    return this.run(
      scope,
      consent,
      requestSignal,
      () => tableAiEditPrompt(input),
      (raw) => parseTableAiEditProposal(raw, input)
    );
  }
  private async run<T>(
    scope: DocumentSourceScope,
    consent: boolean,
    requestSignal: AbortSignal,
    buildPrompt: () => GenerationPrompt,
    parse: (raw: unknown) => T
  ) {
    if (consent !== true || !this.available(scope))
      throw new TableGenerationError("TABLE_GENERATION_DENIED");
    if (this.active.has(scope.owner_id)) throw new TableGenerationError("TABLE_GENERATION_BUSY");
    let prompt;
    try {
      prompt = buildPrompt();
    } catch {
      throw new TableGenerationError("TABLE_GENERATION_INVALID");
    }
    const epoch = this.epoch(scope.owner_id),
      controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, requestSignal, AbortSignal.timeout(90000)]);
    const ensure = () => {
      signal.throwIfAborted();
      if (this.stopped || this.epoch(scope.owner_id) !== epoch || !this.allowed(scope))
        throw new TableGenerationError("TABLE_GENERATION_DENIED");
    };
    const done = Promise.resolve().then(async () => {
      const timer = setInterval(() => {
        try {
          ensure();
        } catch {
          controller.abort();
        }
      }, 250);
      timer.unref();
      try {
        ensure();
        const raw = await this.transport({
          scope,
          jobId: randomUUID(),
          prompt,
          signal,
          assertAllowed: ensure
        });
        ensure();
        if (raw.length > 64000) throw Error("Output limit");
        const parsed: unknown = JSON.parse(raw.trim());
        const proposal = parse(parsed);
        ensure();
        return proposal;
      } catch (error) {
        if (signal.aborted) throw new TableGenerationError("TABLE_GENERATION_CANCELLED");
        if (error instanceof TableGenerationError) throw error;
        throw new TableGenerationError("TABLE_GENERATION_FAILED");
      } finally {
        clearInterval(timer);
      }
    });
    this.active.set(scope.owner_id, { controller, done });
    try {
      return await done;
    } finally {
      this.active.delete(scope.owner_id);
    }
  }
  async quiesce(owner: string) {
    const active = this.active.get(owner);
    if (active) {
      active.controller.abort();
      await active.done.catch(() => undefined);
    }
  }
  async stop() {
    this.stopped = true;
    const all = [...this.active.values()];
    for (const item of all) item.controller.abort();
    await Promise.allSettled(all.map((item) => item.done));
  }
  privacyAdapter(): PrivacyAdapter {
    return {
      id: "table-generation",
      quiesce: async (owner, epoch) => {
        await this.quiesce(owner);
        return { drained: true, fence_epoch: epoch };
      },
      export: () =>
        Promise.resolve({
          records: {},
          originals: [],
          complete: true,
          limitations: [
            "Table generation drafts are ephemeral; accepted data is stored by its destination workspace. Canonical usage accounting is retained."
          ]
        }),
      delete: () => Promise.resolve({ deleted_records: 0 })
    };
  }
}
