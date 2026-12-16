import { describe, expect, it, vi } from "vitest";
import type { ModelRequest } from "@cosmora/contracts";
import { GatewayRunError } from "@cosmora/model-gateway";
import { adaptReasoningRequest } from "../src/account-settings/adaptive-reasoning.js";
const request = (): ModelRequest => ({
  request_id: "request",
  project_id: "chat",
  run_id: "run",
  agent_id: "chat",
  role: "assistant",
  task_type: "chat_response",
  messages: [
    { role: "system", content: "System" },
    { role: "user", content: "Original current request" }
  ],
  constraints: { max_output_tokens: 4096, timeout_ms: 30000 },
  routing: {
    preferred_provider: "configured",
    preferred_model_alias: "gpt-6",
    fallback_allowed: false,
    required_features: ["streaming"],
    confidential: false,
    estimated_input_tokens: 100,
    max_cost: { amount: 1, currency: "USD" },
    optimize_for: "balanced"
  },
  idempotency_key: "run"
});
const config = (subject: string) => ({
  subject: { content: subject },
  profile: "mars" as const,
  turbo: false,
  manualEffort: null,
  allowAutoRoute: false,
  routes: undefined,
  gateway: { assertRoute: vi.fn() }
});
describe("adaptive reasoning request", () => {
  it("uses Auto per query, preserving the original text, output reservation and policy", () => {
    const r = request();
    const low = adaptReasoningRequest(r, config("Привет!"));
    const high = adaptReasoningRequest(r, config("Проверь расчёт и докажи вывод"));
    expect(low.constraints.reasoning_effort).toBe("low");
    expect(high.constraints.reasoning_effort).toBe("high");
    expect(high.messages.some((m) => m.content.includes("check the draft"))).toBe(true);
    expect(high.messages.at(-1)).toEqual(r.messages.at(-1));
    expect(high.constraints.max_output_tokens).toBe(4096);
    expect(high.routing.max_cost).toEqual(r.routing.max_cost);
    expect(high.routing.fallback_allowed).toBe(false);
    expect(r.constraints.reasoning_effort).toBeUndefined();
  });
  it("preserves manual effort and explicit Turbo semantics", () => {
    const r = request(),
      opts = config("Докажи теорему");
    expect(
      adaptReasoningRequest(r, { ...opts, manualEffort: "medium" }).constraints.reasoning_effort
    ).toBe("medium");
    const turbo = adaptReasoningRequest(r, { ...opts, manualEffort: "high", turbo: true });
    expect(turbo.constraints.reasoning_effort).toBe("high");
    expect(
      adaptReasoningRequest(r, { ...opts, manualEffort: null, turbo: true }).constraints
        .reasoning_effort
    ).toBe("low");
    expect(turbo.messages).toEqual(r.messages);
  });
  it("uses only an authorized feasible alternate route, and never raises permissions or budgets", () => {
    const r = request(),
      opts = {
        ...config("Докажи теорему"),
        allowAutoRoute: true,
        routes: { fast: "configured:gpt-5", large: "other:gpt-6-pro" }
      };
    const routed = adaptReasoningRequest(r, opts);
    expect(routed.routing.preferred_provider).toBe("other");
    expect(routed.routing.max_cost).toEqual(r.routing.max_cost);
    const privateRequest = { ...r, routing: { ...r.routing, confidential: true } };
    expect(adaptReasoningRequest(privateRequest, opts).routing.preferred_provider).toBe(
      "configured"
    );
    expect(
      adaptReasoningRequest(r, { ...opts, allowAutoRoute: false }).routing.preferred_provider
    ).toBe("configured");
    expect(
      adaptReasoningRequest(r, { ...opts, manualEffort: "high" }).routing.preferred_provider
    ).toBe("configured");
    expect(
      adaptReasoningRequest({ ...r, routing: { ...r.routing, optimize_for: "cost" } }, opts).routing
        .preferred_provider
    ).toBe("configured");
    expect(
      adaptReasoningRequest(r, { ...opts, routes: { ...opts.routes, large: "mock:gpt-6" } }).routing
        .preferred_provider
    ).toBe("configured");
    const rejecting = {
      ...opts,
      gateway: {
        assertRoute: vi.fn(() => {
          throw new GatewayRunError("ROUTE_UNAVAILABLE", "configured", "fixture", false);
        })
      }
    };
    const unchanged = adaptReasoningRequest(r, rejecting);
    expect(unchanged.routing.preferred_provider).toBe("configured");
    expect(unchanged.messages).toEqual(r.messages);
  });
  it("skips non-chat/tool transcripts and does not invent unsupported native effort", () => {
    const r = request(),
      opts = config("Проанализируй данные");
    const work = { ...r, task_type: "manager_plan" };
    expect(adaptReasoningRequest(work, opts)).toBe(work);
    const project = { ...r, task_type: "project_chat" };
    expect(
      adaptReasoningRequest(project, {
        ...opts,
        allowAutoRoute: true,
        routes: { large: "other:gpt-6" }
      }).routing.preferred_provider
    ).toBe("configured");
    const unsupported = { ...r, routing: { ...r.routing, preferred_model_alias: "other-model" } };
    expect(adaptReasoningRequest(unsupported, opts).constraints.reasoning_effort).toBeUndefined();
  });
});
