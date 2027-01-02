import { prepareMirage } from "./mirage.js";
import type { ModelRequest } from "@cosmora/contracts";
import type { ServerConfig } from "@cosmora/config";
import {
  estimateInputTokensUpperBound,
  estimateReasoningPlan,
  REASONING_SELF_CHECK,
  type ReasoningEffort
} from "@cosmora/core";
import { GatewayRunError, type ModelGateway } from "@cosmora/model-gateway";
import type { ModelProfileId } from "./execution-profile.js";
import type { AccountStore } from "./account-store.js";

type Subject = { content: string; attachments?: readonly unknown[] | undefined };
type Gateway = Partial<Pick<ModelGateway, "assertRoute">>;
const nativeEffort = (alias: string) => /^(gpt-[56]|o[1-9])/i.test(alias);
function canUse(gateway: Gateway, request: ModelRequest): boolean {
  if (!gateway.assertRoute) return false;
  try {
    gateway.assertRoute(request);
    return true;
  } catch (error) {
    if (!(error instanceof GatewayRunError)) throw error;
    return false;
  }
}

/** Adapt one human-facing chat request, with no extra model invocation. */
export function adaptReasoningRequest(
  request: ModelRequest,
  options: {
    subject: Subject;
    profile: ModelProfileId;
    turbo: boolean;
    manualEffort: ReasoningEffort | null;
    allowAutoRoute: boolean;
    routes: ServerConfig["chatTaskSplitRoutes"];
    gateway: Gateway;
  }
): ModelRequest {
  const { subject, profile, turbo, manualEffort, gateway } = options;
  // Machine/tool protocols must never receive this conversational instruction.
  if (
    !["chat_response", "project_chat"].includes(request.task_type) ||
    request.tools?.length ||
    request.messages.some((m) => m.role === "tool" || m.tool_calls?.length)
  )
    return request;
  const plan = estimateReasoningPlan(subject);
  // Turbo skips the extra self-check. Only automatic effort gets its speed preset.
  const effort =
    manualEffort ??
    (turbo || profile === "mercurius" ? "low" : profile === "jupiter" ? "high" : plan.effort);
  const withEffort = (base: ModelRequest): ModelRequest => {
    const constraints = { ...base.constraints };
    if (nativeEffort(base.routing.preferred_model_alias)) constraints.reasoning_effort = effort;
    else delete constraints.reasoning_effort;
    return { ...base, constraints };
  };
  let adjusted = withEffort(request);
  // Only Auto + the existing explicit task-decomposition opt-in may select a
  // configured alternative; never change a pinned model, privacy or cost policy.
  const route =
    options.allowAutoRoute &&
    !manualEffort &&
    request.task_type === "chat_response" &&
    request.routing.optimize_for !== "cost" &&
    !request.routing.confidential &&
    !subject.attachments?.length &&
    !request.messages.some((m) => m.images?.length)
      ? effort === "low"
        ? options.routes?.fast
        : effort === "high"
          ? options.routes?.large
          : undefined
      : undefined;
  if (route) {
    const split = route.indexOf(":");
    const provider = route.slice(0, split),
      alias = route.slice(split + 1);
    if (
      split > 0 &&
      alias &&
      (provider !== "mock" || request.routing.preferred_provider === "mock")
    ) {
      const candidate = withEffort({
        ...adjusted,
        routing: { ...adjusted.routing, preferred_provider: provider, preferred_model_alias: alias }
      });
      if (canUse(gateway, candidate)) adjusted = candidate;
    }
  }
  if (!plan.selfCheck || turbo || effort === "low") return adjusted;
  const messages = [
    ...adjusted.messages.slice(0, 1),
    { role: "system" as const, content: REASONING_SELF_CHECK },
    ...adjusted.messages.slice(1)
  ];
  const candidate = {
    ...adjusted,
    messages,
    routing: {
      ...adjusted.routing,
      estimated_input_tokens: estimateInputTokensUpperBound(messages)
    }
  };
  // Optional instructions cannot invalidate a previously feasible route or
  // force a new provider/cost ceiling. Fall back to the unaugmented request.
  return canUse(gateway, candidate) ? candidate : adjusted;
}

/** The project has its own model route. Only effort and the conversational
 * review instruction may adapt; never switch that route to a chat candidate. */
export function adaptProjectReasoningRequest(
  request: ModelRequest,
  subject: Subject | undefined,
  owner: string,
  account: AccountStore | undefined,
  gateway: Gateway
): ModelRequest {
  if (!account) return request;
  const execution = account.getExecution(owner);
  if (execution.model_profile === "mirage")
    return prepareMirage(request, account.mirageRoute(owner), gateway);
  if (!subject) return request;
  return adaptReasoningRequest(request, {
    subject,
    profile: execution.model_profile,
    turbo: execution.turbo,
    manualEffort: account.getReasoning(owner) ?? request.constraints.reasoning_effort ?? null,
    allowAutoRoute: false,
    routes: undefined,
    gateway
  });
}
