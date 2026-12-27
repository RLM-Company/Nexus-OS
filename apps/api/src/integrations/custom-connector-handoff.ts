import type { CustomScope } from "./custom-connector-store.js";
import type { CustomConnectorModeStore } from "./custom-connector-mode-store.js";
import type { CustomConnectorExecution } from "./custom-connector-execution.js";
import { integrationArgumentHash } from "../integration-request-key.js";

export type ProposalVariant = "primary" | "alternative";

function select(
  proposal: ReturnType<CustomConnectorModeStore["review"]>,
  variant?: ProposalVariant
) {
  const second = proposal.alternative_plan;
  if (second ? variant !== "primary" && variant !== "alternative" : variant !== undefined)
    throw Error("CUSTOM_VARIANT_REQUIRED");
  if (second && variant === "alternative" && second.body)
    return {
      plan: second,
      args: {
        ...(proposal.arguments as Record<string, unknown>),
        body: JSON.parse(second.body) as unknown
      }
    };
  return { plan: proposal.plan, args: proposal.arguments };
}

/** Only an owner-authenticated route calls this bridge. It never grants access
 * or dispatches from a model tool. The proposal ID is the stable request ID
 * even if the owner reloads the review screen or loses an HTTP response. */
export class CustomConnectorHandoff {
  constructor(
    private readonly proposals: CustomConnectorModeStore,
    private readonly execution: CustomConnectorExecution,
    private readonly assertStars: (scope: CustomScope, subjectId: string, digest: string) => void
  ) {}

  private current(scope: CustomScope, generation: string, proposalId: string) {
    const proposal = this.proposals.review(scope, generation, proposalId);
    const binding = integrationArgumentHash([generation, proposal]);
    if (proposal.mode === "stars") this.assertStars(scope, proposal.subject_id, binding);
    return { proposal, binding };
  }

  review(scope: CustomScope, generation: string, proposalId: string) {
    const { proposal, binding } = this.current(scope, generation, proposalId);
    if (!proposal.alternative_plan && !proposal.readback_operation_id) return proposal;
    const decision = this.execution.decision(scope, proposal.connector_id, proposalId, binding);
    return decision ? { ...proposal, decision } : proposal;
  }

  // Compile a separate, owner-approved GET from the original immutable choice.
  // The client cannot supply an address, arguments, or override the chosen body.
  private readback(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string
  ) {
    const { proposal, binding } = this.current(scope, generation, proposalId);
    const id = proposal.connector_id;
    const operation = proposal.readback_operation_id;
    if (!operation) throw Error("CUSTOM_READBACK_UNAVAILABLE");
    const decision = this.execution.decision(scope, id, proposalId, binding, grantGeneration);
    if (!decision || !["SUCCEEDED", "FAILED", "RESERVED"].includes(decision.status))
      throw Error("CUSTOM_READBACK_NOT_READY");
    const chosen = select(proposal, decision.variant === "single" ? undefined : decision.variant);
    const { path, query } = chosen.args as Record<string, unknown>;
    const args = { ...(path ? { path } : {}), ...(query ? { query } : {}) };
    const call = {
      revision: proposal.revision,
      generation: grantGeneration,
      operation_id: operation,
      arguments: args
    };
    const preview = this.execution.plan(scope, id, call);
    const body = chosen.plan.body;
    if (
      !body ||
      !["PUT", "PATCH"].includes(chosen.plan.method) ||
      preview.plan.method !== "GET" ||
      preview.plan.body !== undefined ||
      preview.plan.url !== chosen.plan.url
    )
      throw Error("CUSTOM_READBACK_UNAVAILABLE");
    return {
      id,
      binding,
      call,
      body,
      variant: decision.variant,
      preview: {
        ...preview,
        request_id: proposalId,
        proposal_generation: generation,
        grant_generation: grantGeneration,
        variant: decision.variant
      }
    };
  }

  previewReadback(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string
  ) {
    return this.readback(scope, generation, proposalId, grantGeneration).preview;
  }

  verify(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    digest: string,
    assertContext: () => void
  ) {
    assertContext();
    const read = this.readback(scope, generation, proposalId, grantGeneration);
    if (read.preview.reviewed_plan_sha256 !== digest) throw Error("CUSTOM_PLAN_CHANGED");
    return this.execution.invoke(
      scope,
      read.id,
      { ...read.call, request_id: proposalId, reviewed_plan_sha256: digest },
      () => {
        assertContext();
        if (this.current(scope, generation, proposalId).binding !== read.binding)
          throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
      },
      { variant: read.variant, binding: read.binding, verifyBody: read.body }
    );
  }

  preview(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    variant?: ProposalVariant
  ) {
    const { proposal } = this.current(scope, generation, proposalId);
    const selected = select(proposal, variant);
    const call = {
      revision: proposal.revision,
      generation: grantGeneration,
      operation_id: proposal.operation_id,
      arguments: selected.args
    };
    const plan = this.execution.plan(scope, proposal.connector_id, call);
    if (integrationArgumentHash(plan.plan) !== integrationArgumentHash(selected.plan))
      throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
    return {
      ...plan,
      ...(variant ? { variant } : {}),
      connector_id: proposal.connector_id,
      request_id: proposalId,
      proposal_generation: generation,
      grant_generation: grantGeneration
    };
  }

  invoke(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    reviewedDigest: string,
    assertContext: () => void = () => {},
    variant?: ProposalVariant
  ) {
    assertContext();
    const preview = this.preview(scope, generation, proposalId, grantGeneration, variant);
    if (preview.reviewed_plan_sha256 !== reviewedDigest) throw Error("CUSTOM_PLAN_CHANGED");
    const { proposal, binding } = this.current(scope, generation, proposalId);
    const guard = () => {
      assertContext();
      if (this.current(scope, generation, proposalId).binding !== binding)
        throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
    };
    return this.execution.invoke(
      scope,
      proposal.connector_id,
      {
        revision: proposal.revision,
        generation: grantGeneration,
        operation_id: proposal.operation_id,
        arguments: select(proposal, variant).args,
        request_id: proposalId,
        reviewed_plan_sha256: reviewedDigest
      },
      guard,
      variant || proposal.readback_operation_id
        ? { variant: variant ?? "single", binding }
        : undefined
    );
  }
}
