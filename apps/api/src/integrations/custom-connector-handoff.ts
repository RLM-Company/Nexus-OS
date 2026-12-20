import type { CustomScope } from "./custom-connector-store.js";
import type { CustomConnectorModeStore } from "./custom-connector-mode-store.js";
import type { CustomConnectorExecution } from "./custom-connector-execution.js";
import { integrationArgumentHash } from "../integration-request-key.js";

/** Only an owner-authenticated route calls this bridge. It never grants access
 * or dispatches from a model tool. The proposal ID is the stable request ID
 * even if the owner reloads the review screen or loses an HTTP response. */
export class CustomConnectorHandoff {
  constructor(
    private readonly proposals: CustomConnectorModeStore,
    private readonly execution: CustomConnectorExecution
  ) {}

  preview(scope: CustomScope, generation: string, proposalId: string, grantGeneration: string) {
    const proposal = this.proposals.review(scope, generation, proposalId);
    const call = {
      revision: proposal.revision,
      generation: grantGeneration,
      operation_id: proposal.operation_id,
      arguments: proposal.arguments
    };
    const plan = this.execution.plan(scope, proposal.connector_id, call);
    if (integrationArgumentHash(plan.plan) !== integrationArgumentHash(proposal.plan))
      throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
    return {
      ...plan,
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
    assertContext: () => void = () => {}
  ) {
    assertContext();
    const preview = this.preview(scope, generation, proposalId, grantGeneration);
    if (preview.reviewed_plan_sha256 !== reviewedDigest) throw Error("CUSTOM_PLAN_CHANGED");
    const proposal = this.proposals.review(scope, generation, proposalId);
    const snapshot = integrationArgumentHash(proposal);
    const guard = () => {
      assertContext();
      if (
        integrationArgumentHash(this.proposals.review(scope, generation, proposalId)) !== snapshot
      )
        throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
    };
    return this.execution.invoke(
      scope,
      proposal.connector_id,
      {
        revision: proposal.revision,
        generation: grantGeneration,
        operation_id: proposal.operation_id,
        arguments: proposal.arguments,
        request_id: proposalId,
        reviewed_plan_sha256: reviewedDigest
      },
      guard
    );
  }
}
