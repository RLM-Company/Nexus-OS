import { randomUUID } from "node:crypto";
import type { DocumentSourceScope } from "@cosmora/db";
import type { DocumentGenerationTransport } from "../documents-v2-generation-transport.js";
import {
  connectorBuilderPrompt,
  compileConnectorBuilderProposal,
  type ConnectorBuilderInput
} from "./custom-connector-builder.js";

type Active = { controller: AbortController; done: Promise<unknown> };

/** Only ephemeral proposals. The existing model gateway owns all accounting;
 * no connector dispatch or registry mutation is possible through this service. */
export class CustomConnectorBuilder {
  private readonly active = new Map<string, Active>();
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
    input: ConnectorBuilderInput,
    consent: boolean,
    outer: AbortSignal
  ) {
    if (consent !== true || !this.available(scope)) throw Error("CUSTOM_BUILDER_DENIED");
    if (this.active.has(scope.owner_id) || this.active.size >= 4)
      throw Error("CUSTOM_BUILDER_BUSY");
    const prompt = connectorBuilderPrompt(input);
    const epoch = this.epoch(scope.owner_id);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, outer, AbortSignal.timeout(90_000)]);
    const guard = () => {
      signal.throwIfAborted();
      if (this.stopped || this.epoch(scope.owner_id) !== epoch || !this.allowed(scope))
        throw Error("CUSTOM_BUILDER_DENIED");
    };
    const done = Promise.resolve().then(async () => {
      const timer = setInterval(() => {
        try {
          guard();
        } catch {
          controller.abort();
        }
      }, 250);
      timer.unref();
      try {
        guard();
        const raw = await this.transport({
          scope,
          jobId: randomUUID(),
          prompt,
          signal,
          assertAllowed: guard
        });
        guard();
        if (Buffer.byteLength(raw) > 48_000) throw Error("CUSTOM_BUILDER_OUTPUT_LIMIT");
        const result = compileConnectorBuilderProposal(input, JSON.parse(raw.trim()) as unknown);
        guard();
        return result;
      } catch {
        if (signal.aborted) throw Error("CUSTOM_BUILDER_CANCELLED");
        throw Error("CUSTOM_BUILDER_GENERATION_FAILED");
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
    if (!active) return;
    active.controller.abort();
    await Promise.allSettled([active.done]);
  }

  async stop() {
    this.stopped = true;
    const active = [...this.active.values()];
    for (const entry of active) entry.controller.abort();
    await Promise.allSettled(active.map((entry) => entry.done));
  }
}
