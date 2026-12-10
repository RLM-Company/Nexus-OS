import {
  buildDocumentPlanPrompt,
  buildDocumentSectionPrompt,
  parseDocumentGenerationPlan,
  parseDocumentSectionProposal,
  buildDocumentSelectionPrompt,
  parseDocumentSelectionProposal,
  type DocumentSelection,
  buildDocumentReviewPrompt,
  parseDocumentReview,
  type ReviewContext
} from "@cosmora/core";
import {
  documentGenerationFingerprint,
  type DocumentGenerationStore,
  type DocumentsV2Store,
  type DocumentSourceScope,
  type DocumentGenerationInput
} from "@cosmora/db";
import type { DocumentsV2 } from "@cosmora/contracts";
import type {
  DocumentGenerationTransport,
  GenerationPrompt
} from "./documents-v2-generation-transport.js";

import {
  resolveDocumentSemanticContext,
  type DocumentSemanticRanker
} from "./documents-v2-semantic.js";

type Base = {
  id: string;
  document_id: string;
  revision: number;
  brief: string;
  consent: true;
};
type Active = { owner: string; controller: AbortController; done: Promise<void> };

export class DocumentsV2GenerationService {
  private readonly active = new Map<string, Active>();
  private stopped = false;
  constructor(
    private readonly documents: DocumentsV2Store,
    readonly jobs: DocumentGenerationStore,
    private readonly transport: DocumentGenerationTransport,
    /** Must enforce current project policy and emergency stop; never infer permission from consent alone. */
    private readonly dispatchAllowed: (scope: DocumentSourceScope) => boolean,
    private readonly semanticRanker?: DocumentSemanticRanker
  ) {}
  available(scope: DocumentSourceScope): boolean {
    return !this.stopped && this.dispatchAllowed(scope);
  }
  assertAllowed(scope: DocumentSourceScope): void {
    if (!this.available(scope)) throw Error("GENERATION_DISPATCH_DENIED");
  }
  startPlan(scope: DocumentSourceScope, input: Base) {
    if (input.consent !== true) throw Error("GENERATION_CONSENT_REQUIRED");
    this.assertAllowed(scope);
    const doc = this.documents.get(scope, input.document_id, input.revision);
    const prompt = buildDocumentPlanPrompt(doc, input.brief);
    return this.start(
      scope,
      doc,
      {
        id: input.id,
        document_id: doc.id,
        revision: doc.revision,
        kind: "plan",
        block_id: null,
        input_sha256: documentGenerationFingerprint(prompt)
      },
      prompt
    );
  }
  startSection(
    scope: DocumentSourceScope,
    input: Base & { plan_id: string; block_id: string; approved: true }
  ) {
    if (input.consent !== true || input.approved !== true)
      throw Error("GENERATION_CONSENT_REQUIRED");
    this.assertAllowed(scope);
    const doc = this.documents.get(scope, input.document_id, input.revision);
    const planJob = this.jobs.get(scope, doc.id, input.plan_id);
    if (
      planJob.kind !== "plan" ||
      planJob.status !== "succeeded" ||
      planJob.revision !== doc.revision ||
      planJob.input_sha256 !==
        documentGenerationFingerprint(buildDocumentPlanPrompt(doc, input.brief))
    )
      throw Error("GENERATION_PLAN_MISMATCH");
    const planValue = planJob.result as { sections?: unknown } | null;
    const plan = parseDocumentGenerationPlan(doc, planValue?.sections);
    const prompt = buildDocumentSectionPrompt(doc, plan, input.block_id, input.brief);
    return this.start(
      scope,
      doc,
      {
        id: input.id,
        document_id: doc.id,
        revision: doc.revision,
        kind: "section",
        block_id: input.block_id,
        input_sha256: documentGenerationFingerprint(prompt)
      },
      prompt
    );
  }
  startSelection(scope: DocumentSourceScope, input: Base & DocumentSelection) {
    if (input.consent !== true) throw Error("GENERATION_CONSENT_REQUIRED");
    this.assertAllowed(scope);
    const document = this.documents.get(scope, input.document_id, input.revision);
    const selection = {
      block_id: input.block_id,
      start_utf16: input.start_utf16,
      end_utf16: input.end_utf16
    };
    const prompt = buildDocumentSelectionPrompt(document, selection, input.brief);
    return this.start(
      scope,
      document,
      {
        id: input.id,
        document_id: document.id,
        revision: document.revision,
        kind: "selection",
        block_id: selection.block_id,
        input_sha256: documentGenerationFingerprint(prompt)
      },
      prompt,
      (raw) => parseDocumentSelectionProposal(document, selection, raw)
    );
  }
  startReview(scope: DocumentSourceScope, input: Base, context: ReviewContext) {
    if (input.consent !== true) throw Error("GENERATION_CONSENT_REQUIRED");
    this.assertAllowed(scope);
    const doc = this.documents.get(scope, input.document_id, input.revision);
    const prompt = buildDocumentReviewPrompt(doc, context);
    let resolved = context;
    return this.start(
      scope,
      doc,
      {
        id: input.id,
        document_id: doc.id,
        revision: doc.revision,
        kind: "review",
        block_id: null,
        input_sha256: documentGenerationFingerprint(
          context.semantic_candidates
            ? {
                ...prompt,
                input: JSON.stringify({
                  prompt: prompt.input,
                  candidates: context.semantic_candidates
                })
              }
            : prompt
        )
      },
      prompt,
      (raw) => parseDocumentReview(doc, resolved, raw),
      context.semantic_candidates
        ? async (signal) => {
            resolved = await resolveDocumentSemanticContext(context, this.semanticRanker, signal);
            return buildDocumentReviewPrompt(doc, resolved);
          }
        : undefined
    );
  }
  private start(
    scope: DocumentSourceScope,
    document: DocumentsV2,
    input: DocumentGenerationInput,
    prompt: GenerationPrompt,
    parseSelection?: (raw: unknown) => unknown,
    preparePrompt?: (signal: AbortSignal) => Promise<GenerationPrompt>
  ) {
    const accepted = this.jobs.begin(scope, input);
    if (accepted.duplicate) return accepted.job;
    const controller = new AbortController();
    const ensure = () => {
      controller.signal.throwIfAborted();
      this.assertAllowed(scope);
      if (
        !this.jobs.active(scope, input.id) ||
        this.documents.get(scope, document.id).revision !== document.revision
      )
        throw Error("GENERATION_INTERRUPTED");
    };
    const done = Promise.resolve().then(async () => {
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        ensure();
        timer = setInterval(() => {
          try {
            ensure();
          } catch {
            controller.abort();
          }
        }, 250);
        timer.unref();
        const dispatchPrompt = preparePrompt ? await preparePrompt(controller.signal) : prompt;
        ensure();
        const raw = await this.transport({
          scope,
          jobId: input.id,
          prompt: dispatchPrompt,
          signal: controller.signal,
          assertAllowed: ensure
        });
        ensure();
        if (raw.length > 64000) throw Error("GENERATION_OUTPUT_LIMIT");
        const parsed: unknown = JSON.parse(raw.trim());
        const result = parseSelection
          ? parseSelection(parsed)
          : input.kind === "plan"
            ? parseDocumentGenerationPlan(document, parsed)
            : parseDocumentSectionProposal(document, input.block_id!, parsed);
        ensure();
        this.jobs.finish(scope, input.id, result, null);
      } catch (cause) {
        this.jobs.finish(
          scope,
          input.id,
          null,
          controller.signal.aborted
            ? "INTERRUPTED"
            : cause instanceof Error && cause.message === "GENERATION_SEMANTIC_UNAVAILABLE"
              ? cause.message
              : "GENERATION_FAILED"
        );
      } finally {
        if (timer) clearInterval(timer);
        this.active.delete(input.id);
      }
    });
    this.active.set(input.id, { owner: scope.owner_id, controller, done });
    // A DB failure must leave the durable running claim, not cause an unhandled rejection.
    void done.catch(() => undefined);
    return accepted.job;
  }
  cancel(scope: DocumentSourceScope, documentId: string, id: string) {
    const job = this.jobs.cancel(scope, documentId, id);
    this.active.get(id)?.controller.abort();
    return job;
  }
  async quiesce(owner: string) {
    const jobs = [...this.active.values()].filter((job) => job.owner === owner);
    for (const job of jobs) job.controller.abort();
    await Promise.all(jobs.map((job) => job.done));
    await this.semanticRanker?.drain();
    if (this.jobs.hasActiveOwner(owner)) throw Error("GENERATION_DRAIN_UNCONFIRMED");
  }
  async stop() {
    this.stopped = true;
    const jobs = [...this.active.values()];
    for (const job of jobs) job.controller.abort();
    await Promise.all(jobs.map((job) => job.done));
    await this.semanticRanker?.drain();
  }
}
