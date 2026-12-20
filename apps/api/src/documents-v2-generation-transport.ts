import type { ChatService } from "@cosmora/core";
import { estimateInputTokensUpperBound } from "@cosmora/core";
import type {
  ModelGateway,
  ModelGatewayStreamEvent,
  ModelRouteAttempt
} from "@cosmora/model-gateway";
import type { DocumentSourceScope } from "@cosmora/db";
import type { SharedOwnerBudget } from "./account-settings/shared-owner-budget.js";

export type GenerationPrompt = { system: string; input: string };
export type DocumentGenerationTransport = (input: {
  scope: DocumentSourceScope;
  jobId: string;
  prompt: GenerationPrompt;
  signal: AbortSignal;
  assertAllowed: () => void;
}) => Promise<string>;

/** One authorized dispatch, using the existing canonical auxiliary document ledger. */
export function createDocumentGenerationTransport(
  gateway: Pick<ModelGateway, "stream" | "assertRoute">,
  chat: Pick<ChatService, "buildRequest">,
  budget: Pick<SharedOwnerBudget, "reserve" | "reconcile" | "uncertain" | "releaseBeforeDispatch">,
  namespace: "documents-v2" | "tables-v2" | "custom-connectors-v2" = "documents-v2"
): DocumentGenerationTransport {
  return async ({ scope, jobId, prompt, signal, assertAllowed }) => {
    assertAllowed();
    if (prompt.input.length > 40_000) throw Error("GENERATION_CONTEXT_LIMIT");
    const request = chat.buildRequest({ chatId: scope.project_id, runId: jobId, messages: [] });
    request.messages = [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.input }
    ];
    request.routing.required_features = ["streaming"];
    request.routing.fallback_allowed = false;
    request.routing.confidential = true;
    request.routing.estimated_input_tokens = estimateInputTokensUpperBound(request.messages);
    request.constraints.max_output_tokens = Math.min(request.constraints.max_output_tokens, 4096);
    request.constraints.timeout_ms = Math.min(request.constraints.timeout_ms || 90_000, 90_000);
    request.idempotency_key = namespace + ":" + jobId;
    gateway.assertRoute(request);
    let route: ModelRouteAttempt | undefined;
    let settled = false;
    let completion: Extract<ModelGatewayStreamEvent, { type: "response.completed" }> | undefined;
    let output = "";
    try {
      for await (const event of gateway.stream(request, signal)) {
        if (event.type === "response.completed") {
          if (!route || route.attempt !== event.route.attempt || completion)
            throw Error("GENERATION_UNEXPECTED_COMPLETION");
          // Account for late completion even if cancellation has arrived.
          await budget.reconcile(scope.owner_id, jobId, event);
          settled = true;
          completion = event;
          continue;
        }
        signal.throwIfAborted();
        assertAllowed();
        if (event.type === "route.selected") {
          if (route) throw Error("GENERATION_RETRY_REQUIRES_APPROVAL");
          const selected = event.route;
          const accepted = budget.reserve({
            generation: namespace,
            ownerId: scope.owner_id,
            runId: jobId,
            attempt: selected.attempt,
            projectId: scope.project_id,
            route: selected
          });
          if (!accepted) throw Error("GENERATION_BUDGET_DENIED");
          route = selected;
          try {
            signal.throwIfAborted();
            assertAllowed();
          } catch (error) {
            // Generator is still paused at route.selected; no dispatch has happened.
            budget.releaseBeforeDispatch({
              ownerId: scope.owner_id,
              runId: jobId,
              attempt: selected.attempt,
              reason: "local_before_dispatch"
            });
            settled = true;
            throw error;
          }
        } else if (event.type === "text.delta") {
          if (!route || completion) throw Error("GENERATION_STREAM_INVALID");
          output += event.delta;
          if (output.length > 64_000) throw Error("GENERATION_OUTPUT_LIMIT");
        } else if (event.type === "route.failed") {
          throw Error("GENERATION_PROVIDER_FAILED");
        } else throw Error("GENERATION_UNEXPECTED_TOOL_CALL");
      }
      signal.throwIfAborted();
      assertAllowed();
      if (!completion || !route || /^(length|max_tokens)$/u.test(completion.finishReason))
        throw Error("GENERATION_INCOMPLETE");
      return output;
    } finally {
      if (route && !settled) {
        try {
          budget.uncertain(scope.owner_id, jobId, route, "UNKNOWN_AFTER_DISPATCH");
        } catch {
          // Existing durable hold remains reserved.
        }
      }
    }
  };
}
