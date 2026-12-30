import type { StarsConnectorAction } from "./custom-connector-stars-guard.js";
import type { CustomScope } from "./custom-connector-store.js";
import type { CustomConnectorModeStore } from "./custom-connector-mode-store.js";
import type { CustomConnectorExecution } from "./custom-connector-execution.js";
import { integrationArgumentHash } from "../integration-request-key.js";

export type ProposalVariant = "primary" | "alternative";

type CheckStage = "readback" | "conflict";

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
    private readonly assertStars: (
      scope: CustomScope,
      subjectId: string,
      digest: string,
      action: StarsConnectorAction
    ) => void
  ) {}

  private current(scope: CustomScope, generation: string, proposalId: string, reading = false) {
    const original = this.proposals.review(scope, generation, proposalId);
    const binding = integrationArgumentHash([generation, original]);
    if (original.mode === "stars")
      this.assertStars(scope, original.subject_id, binding, {
        connector: original.connector_id,
        operation: original.operation_id,
        method: original.plan.method
      });
    const creation =
      original.plan.method === "POST" && original.plan.body && !original.plan.url.includes("?")
        ? this.proposals.creationRead(scope, generation, original.operation_id)
        : undefined;
    const proposal = creation ? { ...original, readback_operation_id: creation.id } : original;
    const assertRead = () => {
      if (proposal.mode === "stars" && proposal.readback_operation_id)
        this.assertStars(scope, proposal.subject_id, binding, {
          connector: proposal.connector_id,
          operation: proposal.readback_operation_id,
          method: "GET"
        });
    };
    if (reading) assertRead();
    return { proposal, binding, creation, assertRead };
  }

  review(scope: CustomScope, generation: string, proposalId: string) {
    const { proposal, binding, assertRead } = this.current(scope, generation, proposalId);
    try {
      assertRead();
    } catch {
      // A write-only grant must not expose the prior GET comparison or its snapshot.
      const { readback_operation_id: hidden, ...write } = proposal;
      void hidden;
      // Keep a rejected write terminal even when the owner can no longer
      // read the record. Do not expose a GET receipt, account or remote ID.
      const decision = this.execution.decision(scope, proposal.connector_id, proposalId, binding);
      return decision?.status === "VERSION_CONFLICT"
        ? { ...write, decision: { status: decision.status, variant: decision.variant } }
        : write;
    }
    const decision = this.execution.decision(scope, proposal.connector_id, proposalId, binding);
    const snapshot =
      proposal.readback_operation_id && proposal.plan.method !== "POST"
        ? this.execution.snapshotStatus(scope, proposal.connector_id, proposalId, binding)
        : null;
    const selectedBody =
      decision?.variant === "alternative" ? proposal.alternative_plan?.body : proposal.plan.body;
    const conflictCheck = decision?.status === "VERSION_CONFLICT";
    const readback =
      proposal.readback_operation_id && decision
        ? this.execution.readProgress(
            scope,
            proposal.connector_id,
            proposalId,
            {
              binding,
              variant: decision.variant,
              conflictCheck,
              ...(selectedBody ? { verifyBody: selectedBody } : {})
            },
            proposal.readback_operation_id
          ).last
        : undefined;
    return {
      ...proposal,
      ...(decision ? { decision } : {}),
      ...(snapshot ? { snapshot } : {}),
      ...(readback ? (conflictCheck ? { conflict_check: readback } : { readback }) : {})
    };
  }

  // Compile a separate, owner-approved GET from the original immutable choice.
  // The client cannot supply an address, arguments, or override the chosen body.
  private readback(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    stage: CheckStage | "snapshot"
  ) {
    const snapshot = stage === "snapshot";
    const conflictCheck = stage === "conflict";
    const { proposal, binding, creation } = this.current(scope, generation, proposalId, true);
    const id = proposal.connector_id;
    const operation = proposal.readback_operation_id;
    if (!operation) throw Error("CUSTOM_READBACK_UNAVAILABLE");
    const decision = this.execution.decision(scope, id, proposalId, binding, grantGeneration);
    const record =
      creation?.kind === "record" && decision && "created_record_id" in decision
        ? decision.created_record_id
        : undefined;
    const number =
      creation?.kind === "record"
        ? record
        : creation?.parameter === "issue_iid"
          ? decision && "gitlab_issue_iid" in decision
            ? decision.gitlab_issue_iid
            : undefined
          : decision && "github_issue_number" in decision
            ? decision.github_issue_number
            : undefined;
    if (creation && (snapshot || decision?.status !== "SUCCEEDED" || number === undefined))
      throw Error("CUSTOM_READBACK_NOT_READY");
    const allowed = conflictCheck ? ["VERSION_CONFLICT"] : ["SUCCEEDED", "FAILED", "RESERVED"];
    if (snapshot ? decision : !decision || !allowed.includes(decision.status))
      throw Error("CUSTOM_READBACK_NOT_READY");
    const variant = decision?.variant ?? "single";
    const chosen = snapshot
      ? { plan: proposal.plan, args: proposal.arguments }
      : select(proposal, variant === "single" ? undefined : variant);
    // Both operations must still be allowed by the same grant. A read-only
    // connection cannot prepare a conditional mutation for another grant.
    if (snapshot || creation)
      this.execution.plan(scope, id, {
        revision: proposal.revision,
        generation: grantGeneration,
        operation_id: proposal.operation_id,
        arguments: chosen.args
      });
    const { path, query } = chosen.args as Record<string, unknown>;
    const args = creation
      ? { path: { [creation.parameter]: creation.numeric ? number : String(number) } }
      : { ...(path ? { path } : {}), ...(query ? { query } : {}) };
    const call = {
      revision: proposal.revision,
      generation: grantGeneration,
      operation_id: operation,
      arguments: args
    };
    const attempt = snapshot
      ? 0
      : this.execution.readProgress(
          scope,
          id,
          proposalId,
          { binding, variant, conflictCheck },
          operation,
          grantGeneration
        ).attempt;
    const preview = this.execution.plan(
      scope,
      id,
      call,
      undefined,
      attempt,
      conflictCheck ? binding : undefined
    );
    const body = chosen.plan.body;
    if (
      !body ||
      !(creation ? chosen.plan.method === "POST" : ["PUT", "PATCH"].includes(chosen.plan.method)) ||
      preview.plan.method !== "GET" ||
      preview.plan.body !== undefined ||
      preview.plan.url !== (creation ? chosen.plan.url + "/" + number : chosen.plan.url)
    )
      throw Error("CUSTOM_READBACK_UNAVAILABLE");
    return {
      id,
      binding,
      call,
      body,
      pendingWrite: decision?.status === "RESERVED",
      alternateBody: proposal.alternative_plan?.body,
      attempt,
      variant,
      record,
      mapping: creation?.kind === "record" ? creation.mapping : undefined,
      preview: {
        ...preview,
        request_id: proposalId,
        proposal_generation: generation,
        grant_generation: grantGeneration,
        ...(conflictCheck ? { conflict_check: true } : {}),
        ...(snapshot ? { snapshot: true } : { variant })
      }
    };
  }

  previewSnapshot(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string
  ) {
    return this.readback(scope, generation, proposalId, grantGeneration, "snapshot").preview;
  }

  async snapshot(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    digest: string,
    assertContext: () => void
  ) {
    assertContext();
    const read = this.readback(scope, generation, proposalId, grantGeneration, "snapshot");
    if (read.preview.reviewed_plan_sha256 !== digest) throw Error("CUSTOM_PLAN_CHANGED");
    const outcome = await this.execution.invoke(
      scope,
      read.id,
      { ...read.call, request_id: proposalId, reviewed_plan_sha256: digest },
      () => {
        assertContext();
        if (this.current(scope, generation, proposalId, true).binding !== read.binding)
          throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
      },
      { variant: "single", binding: read.binding, snapshot: true }
    );
    if (!("before" in outcome)) return outcome;
    // Surface only primitive fields present in the proposed update. Never
    // include unrelated fields, embedded objects, or any transport headers.
    const { before, ...result } = outcome;
    const current = before as Record<string, unknown>;
    // Both choices refer to the same resource. Switching variants should
    // reveal the original value of a field only present in the other choice.
    const keys = new Set(
      [read.body, read.alternateBody].flatMap((body) =>
        body ? Object.keys(JSON.parse(body) as Record<string, unknown>) : []
      )
    );
    const fields = [...keys].filter((key) => {
      if (!Object.hasOwn(current, key)) return false;
      const value = current[key];
      return (
        value === null ||
        typeof value === "number" ||
        typeof value === "boolean" ||
        (typeof value === "string" && value.length <= 256 && !/[\p{Cc}]/u.test(value))
      );
    });
    return {
      ...result,
      before: Object.fromEntries(fields.map((key) => [key, current[key]]))
    };
  }

  previewReadback(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    stage: CheckStage = "readback"
  ) {
    return this.readback(scope, generation, proposalId, grantGeneration, stage).preview;
  }

  verify(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    digest: string,
    assertContext: () => void,
    stage: CheckStage = "readback"
  ) {
    assertContext();
    const read = this.readback(scope, generation, proposalId, grantGeneration, stage);
    if (read.preview.reviewed_plan_sha256 !== digest) throw Error("CUSTOM_PLAN_CHANGED");
    return this.execution.invoke(
      scope,
      read.id,
      { ...read.call, request_id: proposalId, reviewed_plan_sha256: digest },
      () => {
        assertContext();
        if (this.current(scope, generation, proposalId, true).binding !== read.binding)
          throw Error("CUSTOM_MODE_PROPOSAL_CONFLICT");
        // A verification may have started while PATCH was still in flight.
        // Recheck before dispatch and after transport so a late GET cannot
        // present stale fields as evidence for a rejected write.
        if (
          read.pendingWrite &&
          this.execution.decision(scope, read.id, proposalId, read.binding, grantGeneration)
            ?.status === "VERSION_CONFLICT"
        )
          throw Error("CUSTOM_READBACK_NOT_READY");
      },
      {
        variant: read.variant,
        binding: read.binding,
        verifyBody: read.body,
        conflictCheck: stage === "conflict",
        ...(read.record !== undefined
          ? {
              expectedRecord: read.record,
              ...(read.mapping ? { recordMapping: read.mapping } : {})
            }
          : {}),
        readAttempt: read.attempt
      }
    );
  }

  preview(
    scope: CustomScope,
    generation: string,
    proposalId: string,
    grantGeneration: string,
    variant?: ProposalVariant
  ) {
    const { proposal, binding } = this.current(scope, generation, proposalId);
    const selected = select(proposal, variant);
    const call = {
      revision: proposal.revision,
      generation: grantGeneration,
      operation_id: proposal.operation_id,
      arguments: selected.args
    };
    const plan = this.execution.plan(scope, proposal.connector_id, call, {
      requestId: proposalId,
      binding
    });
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
    const { proposal, binding, creation } = this.current(scope, generation, proposalId);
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
      // The decision belongs to this proposal even without a second variant or
      // an approved GET. An execution receipt is not a readback of external state.
      {
        variant: variant ?? "single",
        binding,
        ...(creation?.kind === "record"
          ? {
              recordCreation: { numeric: creation.numeric },
              ...(creation.mapping ? { recordMapping: creation.mapping } : {})
            }
          : { issueCreation: !!creation })
      }
    );
  }
}
