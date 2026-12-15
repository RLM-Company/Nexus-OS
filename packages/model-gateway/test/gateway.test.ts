import type { ModelRegistryDocument, ModelRegistryEntry, ModelRequest } from "@cosmora/contracts";
import { describe, expect, it } from "vitest";
import {
  TASK_COMPLETION_POLICY,
  TASK_COMPLETION_RESERVATION,
  TaskCompletionPolicy
} from "../src/task-completion-policy.js";
import {
  GatewayRunError,
  MockProviderAdapter,
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  OpenAICompatibleAdapter,
  RuntimeClock,
  CLOCK_CONTEXT_RESERVATION,
  type ModelGatewayStreamEvent,
  type ModelProviderAdapter,
  type ProviderStreamEvent
} from "../src/index.js";

const request = (overrides: Partial<ModelRequest> = {}): ModelRequest => ({
  request_id: "request-1",
  project_id: "project-1",
  run_id: "run-1",
  agent_id: "manager",
  role: "manager",
  task_type: "project_chat",
  messages: [
    { role: "system", content: "System" },
    { role: "user", content: "Создай проект" }
  ],
  constraints: { timeout_ms: 1_000, max_output_tokens: 500 },
  routing: {
    preferred_provider: "mock",
    preferred_model_alias: "manager",
    fallback_allowed: true,
    required_features: ["streaming"],
    confidential: false,
    estimated_input_tokens: 100,
    max_cost: null,
    optimize_for: "balanced"
  },
  idempotency_key: "run-1",
  ...overrides
});

const entry = (overrides: Partial<ModelRegistryEntry> = {}): ModelRegistryEntry => ({
  provider_id: "mock",
  model_id: "manager-b0.1",
  aliases: ["manager"],
  protocol: "mock",
  status: "active",
  roles: ["manager"],
  task_types: ["project_chat"],
  capabilities: {
    streaming: true,
    structured_output: false,
    tool_calling: false,
    vision: false
  },
  context_window_tokens: 10_000,
  max_output_tokens: 2_000,
  quality_tier: 1,
  latency_tier: 1,
  pricing: {
    currency: "USD",
    input_per_million_tokens: 0,
    output_per_million_tokens: 0
  },
  privacy: {
    confidential_compatible: true,
    training_usage: "none",
    retention: "zero"
  },
  source: {
    kind: "authorized_discovery",
    verified_at: "2026-08-24T00:00:00.000Z",
    valid_until: "2099-08-24T00:00:00.000Z",
    reference: "test"
  },
  ...overrides
});

const router = (entries: ModelRegistryEntry[]): ModelRouter => {
  const document: ModelRegistryDocument = {
    schema_version: 1,
    registry_version: "gateway-test-1",
    generated_at: "2026-08-24T00:00:00.000Z",
    entries
  };
  return new ModelRouter(new ModelRegistry(document));
};

const collectGateway = async (
  events: AsyncIterable<ModelGatewayStreamEvent>
): Promise<ModelGatewayStreamEvent[]> => {
  const result: ModelGatewayStreamEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
};

const collectProvider = async (
  events: AsyncIterable<ProviderStreamEvent>
): Promise<ProviderStreamEvent[]> => {
  const result: ProviderStreamEvent[] = [];
  for await (const event of events) result.push(event);
  return result;
};

describe("ModelGateway", () => {
  it("delivers completion rules to the adapter without changing output constraints", async () => {
    let received: ModelRequest | undefined;
    const adapter: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      async *stream(value, signal) {
        received = value;
        yield* new MockProviderAdapter().stream(value, signal);
      }
    };
    const gateway = new ModelGateway([adapter], router([entry()]));
    const original = request();
    gateway.assertRoute(original);
    await collectGateway(gateway.stream(original));
    expect(received!.messages[0]).toEqual({
      role: "system",
      content: "System\n\n" + TASK_COMPLETION_POLICY
    });
    expect(received!.messages.slice(1)).toEqual(original.messages.slice(1));
    expect(received!.routing.estimated_input_tokens).toBe(100 + TASK_COMPLETION_RESERVATION);
    expect(received!.constraints).toEqual(original.constraints);
    expect(original.messages).toHaveLength(2);
  });

  it("accounts for completion instructions in route eligibility", () => {
    const gateway = new ModelGateway(
      [new MockProviderAdapter()],
      router([entry({ context_window_tokens: 700, max_output_tokens: 500 })])
    );
    expect(() => gateway.assertRoute(request())).toThrow();
  });

  it("keeps completion policy bounded on reuse and never elevates a user marker", () => {
    const policy = new TaskCompletionPolicy();
    const original = request();
    original.messages.push({ role: "user", content: TASK_COMPLETION_POLICY });
    const first = policy.contextualize(original);
    const second = policy.contextualize(first);
    expect(second.routing.estimated_input_tokens).toBe(first.routing.estimated_input_tokens);
    expect(second.messages).toHaveLength(first.messages.length);
    expect(second.messages.at(-1)).toEqual({ role: "user", content: TASK_COMPLETION_POLICY });
    expect(original.routing.estimated_input_tokens).toBe(100);
  });

  it("accepts only an explicitly reviewed response alias and retains the reported identity", async () => {
    for (const scenario of [
      "allowed",
      "not configured",
      "other model",
      "other provider"
    ] as const) {
      const adapter: ModelProviderAdapter = {
        id: "mock",
        modelId: "manager-b0.1",
        ...(scenario === "not configured" ? {} : { responseModelAliases: ["reviewed-alias"] }),
        async *stream() {
          await Promise.resolve();
          yield {
            type: "response.completed",
            provider: scenario === "other provider" ? "foreign" : "mock",
            model: scenario === "other model" ? "unreviewed" : "reviewed-alias",
            finishReason: "stop",
            usage: { inputTokens: 1, outputTokens: 2 }
          };
        }
      };
      const result = collectGateway(
        new ModelGateway([adapter], router([entry()])).stream(request())
      );
      if (scenario === "allowed")
        expect((await result).at(-1)).toMatchObject({
          type: "response.completed",
          model: "reviewed-alias",
          route: { model_id: "manager-b0.1" }
        });
      else await expect(result).rejects.toMatchObject({ code: "PROVIDER_ERROR", retryable: false });
    }
  });

  it("copies and freezes adapter response aliases instead of trusting a mutable caller list", () => {
    const aliases = ["hy4-free"];
    const adapter = new OpenAICompatibleAdapter({
      id: "cheapvibecode",
      baseUrl: "https://example.test/v1",
      apiKey: "fixture",
      model: "hy4",
      responseModelAliases: aliases
    });
    aliases.push("unreviewed");
    expect(adapter.responseModelAliases).toEqual(["hy4-free"]);
    expect(Object.isFrozen(adapter.responseModelAliases)).toBe(true);
    expect(
      () =>
        new OpenAICompatibleAdapter({
          id: "test",
          baseUrl: "https://example.test/v1",
          apiKey: "fixture",
          model: "hy4",
          responseModelAliases: ["*"]
        })
    ).toThrow("Invalid response model aliases");
  });
  it.each([true, false])(
    "refreshes clock and policy on retry with existing system=%s",
    async (withSystem) => {
      let wall = Date.parse("2026-10-25T20:59:59Z"),
        monotonic = 0;
      const clock = new RuntimeClock({ wallNow: () => wall, monotonicNow: () => monotonic });
      const observed: ModelRequest[] = [];
      const adapter: ModelProviderAdapter = {
        id: "mock",
        modelId: "manager-b0.1",
        stream: async function* (req, signal) {
          observed.push(req);
          if (observed.length === 1) {
            await Promise.resolve();
            throw new GatewayRunError("PROVIDER_ERROR", "mock", "Unavailable", true);
          }
          yield* new MockProviderAdapter().stream(req, signal);
        }
      };
      const gateway = new ModelGateway(
        [adapter],
        router([entry()]),
        [],
        {
          maxAttemptsPerRoute: 2,
          sleep: () => {
            wall += 2000;
            monotonic += 2000;
            return Promise.resolve();
          }
        },
        clock
      );
      const events = await collectGateway(
        gateway.stream(
          request({
            messages: request().messages.filter(
              (message) => withSystem || message.role !== "system"
            )
          })
        )
      );
      expect(
        events
          .filter((event) => event.type === "route.selected")
          .map((event) => event.route.estimated_input_tokens)
      ).toEqual([
        100 + CLOCK_CONTEXT_RESERVATION + TASK_COMPLETION_RESERVATION,
        100 + CLOCK_CONTEXT_RESERVATION + TASK_COMPLETION_RESERVATION
      ]);
      expect(observed).toHaveLength(2);
      for (const req of observed)
        expect(
          req.messages.filter((message) => message.content.startsWith("KOSMORA_RUNTIME_CLOCK_V1"))
        ).toHaveLength(1);
      const refreshedClock = observed[1]!.messages.find((message) =>
        message.content.startsWith("KOSMORA_RUNTIME_CLOCK_V1")
      )!;
      expect(refreshedClock.content).toContain('"local_date":"2026-10-26"');
      expect(refreshedClock.content).toContain('"elapsed_ms":2000');
    }
  );
  it("includes clock context in pre-dispatch registry limits", () => {
    const gateway = new ModelGateway(
      [new MockProviderAdapter()],
      router([entry({ context_window_tokens: 1000, max_output_tokens: 500 })]),
      [],
      {},
      new RuntimeClock()
    );
    expect(() => gateway.assertRoute(request())).toThrow();
  });
  it("rejects duplicate provider adapter identities", () => {
    expect(
      () =>
        new ModelGateway([new MockProviderAdapter(), new MockProviderAdapter()], router([entry()]))
    ).toThrow("adapter IDs must be unique");
  });

  it("routes and streams deterministic mock output", async () => {
    const gateway = new ModelGateway([new MockProviderAdapter()], router([entry()]));
    const events = await collectGateway(gateway.stream(request()));

    expect(events[0]).toMatchObject({
      type: "route.selected",
      route: {
        registry_version: "gateway-test-1",
        provider_id: "mock",
        model_id: "manager-b0.1"
      }
    });
    expect(events.filter((event) => event.type === "text.delta")).toHaveLength(4);
    expect(events.at(-1)).toMatchObject({
      type: "response.completed",
      provider: "mock",
      model: "manager-b0.1",
      calculatedCost: { amount: 0, currency: "USD" }
    });
  });

  it("reports first-token and total timing from the gateway clock", async () => {
    // The gateway is the right place to measure: it sees every delta and can
    // use its injected clock, so no live provider or adapter change is needed.
    const clock = [100, 160, 250];
    const gateway = new ModelGateway([new MockProviderAdapter()], router([entry()]), [], {
      now: () => clock.shift() ?? 250
    });
    const events = await collectGateway(gateway.stream(request()));
    const completion = events.at(-1);
    expect(completion).toMatchObject({
      type: "response.completed",
      timing: { first_token_ms: 60, total_ms: 150 }
    });
    if (completion?.type !== "response.completed" || !completion.timing)
      throw new Error("Expected a timed completion event");
    expect(completion.timing.first_token_ms).toBeLessThanOrEqual(completion.timing.total_ms);
  });

  it("falls back through another registry-approved route before the first delta", async () => {
    const failing: ModelProviderAdapter = {
      id: "primary",
      modelId: "primary-model",
      stream: async function* () {
        await Promise.resolve();
        yield* [] as ProviderStreamEvent[];
        throw new GatewayRunError("PROVIDER_ERROR", "primary", "Unavailable", true);
      }
    };
    const gateway = new ModelGateway(
      [failing, new MockProviderAdapter()],
      router([
        entry({
          provider_id: "primary",
          model_id: "primary-model",
          protocol: "openai-compatible"
        }),
        entry()
      ]),
      ["mock"],
      { maxAttemptsPerRoute: 1 }
    );
    const events = await collectGateway(
      gateway.stream(
        request({
          routing: {
            ...request().routing,
            preferred_provider: "primary",
            preferred_model_alias: "primary-model"
          }
        })
      )
    );

    expect(events.filter((event) => event.type === "route.selected")).toHaveLength(2);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "route.failed", errorCode: "PROVIDER_ERROR" })
    );
    expect(events.at(-1)).toMatchObject({ type: "response.completed", provider: "mock" });
  });

  it("retries a retryable route failure before fallback and records each attempt", async () => {
    let calls = 0;
    const flaky: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        calls += 1;
        if (calls === 1) {
          throw new GatewayRunError("PROVIDER_ERROR", "mock", "Unavailable", true);
        }
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 2 }
        };
      }
    };
    const gateway = new ModelGateway([flaky], router([entry()]), [], {
      maxAttemptsPerRoute: 2,
      retryBaseDelayMs: 0,
      retryMaxDelayMs: 0
    });
    const events = await collectGateway(
      gateway.stream(request({ routing: { ...request().routing, fallback_allowed: false } }))
    );

    expect(calls).toBe(2);
    expect(
      events.filter((event) => event.type === "route.selected").map((event) => event.route.attempt)
    ).toEqual([0, 1]);
    expect(events.find((event) => event.type === "route.failed")).toMatchObject({
      type: "route.failed",
      route: { attempt: 0 },
      retryable: true
    });
    expect(events.at(-1)).toMatchObject({
      type: "response.completed",
      route: { attempt: 1 }
    });
  });

  it("does not fall back after partial provider output", async () => {
    const partial: ModelProviderAdapter = {
      id: "primary",
      modelId: "primary-model",
      stream: async function* () {
        await Promise.resolve();
        yield { type: "text.delta", delta: "partial" };
        throw new GatewayRunError("PROVIDER_ERROR", "primary", "Disconnected", true);
      }
    };
    const gateway = new ModelGateway(
      [partial, new MockProviderAdapter()],
      router([
        entry({
          provider_id: "primary",
          model_id: "primary-model",
          protocol: "openai-compatible"
        }),
        entry()
      ]),
      ["mock"]
    );

    await expect(
      collectGateway(
        gateway.stream(
          request({
            routing: {
              ...request().routing,
              preferred_provider: "primary",
              preferred_model_alias: "primary-model"
            }
          })
        )
      )
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", provider: "primary" });
  });

  it("never repeats a real adapter read failure after a text delta, even when retries and fallback are allowed", async () => {
    let calls = 0;
    let upstream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const source = new ReadableStream<Uint8Array>({
      start(c) {
        upstream = c;
        c.enqueue(
          new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
        );
      }
    });
    const adapter = new OpenAICompatibleAdapter({
      id: "primary",
      model: "primary-model",
      baseUrl: "https://unused.invalid",
      apiKey: "fixture",
      fetchImplementation: () => {
        calls++;
        return Promise.resolve(new Response(source));
      }
    });
    const gateway = new ModelGateway(
      [adapter, new MockProviderAdapter()],
      router([
        entry({ provider_id: "primary", model_id: "primary-model", protocol: "openai-compatible" }),
        entry()
      ]),
      ["mock"],
      { maxAttemptsPerRoute: 3, retryBaseDelayMs: 0, retryMaxDelayMs: 0 }
    );
    const seen: ModelGatewayStreamEvent[] = [];
    await expect(
      (async () => {
        for await (const event of gateway.stream(
          request({
            routing: {
              ...request().routing,
              preferred_provider: "primary",
              preferred_model_alias: "primary-model"
            }
          })
        )) {
          seen.push(event);
          if (event.type === "text.delta") upstream!.error(Error("private transport failure"));
        }
      })()
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", diagnostic: "STREAM_READ_FAILED" });
    expect(calls).toBe(1);
    expect(seen.filter((e) => e.type === "route.selected")).toHaveLength(1);
    expect(seen.some((e) => e.type === "response.completed")).toBe(false);
    expect(JSON.stringify(seen)).not.toContain("private transport failure");
    expect(source.locked).toBe(false);
  });

  it("does not retry a non-retryable provider failure", async () => {
    let calls = 0;
    const rejected: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        calls += 1;
        yield* [] as ProviderStreamEvent[];
        throw new GatewayRunError("PROVIDER_ERROR", "mock", "Rejected", false);
      }
    };
    const gateway = new ModelGateway([rejected], router([entry()]), [], {
      maxAttemptsPerRoute: 3,
      retryBaseDelayMs: 0,
      retryMaxDelayMs: 0
    });

    await expect(collectGateway(gateway.stream(request()))).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: false
    });
    expect(calls).toBe(1);
  });

  it("does not open a provider stream when cancellation already happened", async () => {
    let calls = 0;
    const adapter: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        calls += 1;
        yield* [] as ProviderStreamEvent[];
      }
    };
    const gateway = new ModelGateway([adapter], router([entry()]));
    const controller = new AbortController();
    controller.abort(new Error("Cancelled"));

    await expect(
      collectGateway(gateway.stream(request(), controller.signal))
    ).rejects.toMatchObject({ code: "INTERRUPTED", retryable: false });
    expect(calls).toBe(0);
  });

  it("normalizes provider timeouts and records the failed route", async () => {
    const gateway = new ModelGateway([new MockProviderAdapter("timeout")], router([entry()]));
    await expect(
      collectGateway(
        gateway.stream(
          request({
            constraints: { timeout_ms: 20, max_output_tokens: 500 },
            routing: { ...request().routing, fallback_allowed: false }
          })
        )
      )
    ).rejects.toMatchObject({ code: "PROVIDER_TIMEOUT", retryable: true });
  });

  it("allows a slow stream without an application deadline", async () => {
    const adapter = new MockProviderAdapter("slow_stream");
    const gateway = new ModelGateway([adapter], router([entry()]));
    const events = await collectGateway(
      gateway.stream(
        request({
          constraints: { timeout_ms: 0, max_output_tokens: 500 }
        })
      )
    );
    expect(events.some((event) => event.type === "response.completed")).toBe(true);
  });

  it("opens a route circuit and permits one successful probe after cooldown", async () => {
    let calls = 0;
    let currentTime = 0;
    const recovering: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        calls += 1;
        if (calls <= 2) {
          throw new GatewayRunError("PROVIDER_ERROR", "mock", "Unavailable", true);
        }
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 2 }
        };
      }
    };
    const gateway = new ModelGateway([recovering], router([entry()]), [], {
      maxAttemptsPerRoute: 1,
      circuitFailureThreshold: 2,
      circuitOpenMs: 1_000,
      now: () => currentTime
    });
    const noFallback = request({
      routing: { ...request().routing, fallback_allowed: false }
    });

    await expect(collectGateway(gateway.stream(noFallback))).rejects.toMatchObject({
      code: "PROVIDER_ERROR"
    });
    await expect(collectGateway(gateway.stream(noFallback))).rejects.toMatchObject({
      code: "PROVIDER_ERROR"
    });
    await expect(collectGateway(gateway.stream(noFallback))).rejects.toMatchObject({
      code: "CIRCUIT_OPEN",
      retryable: true
    });
    expect(calls).toBe(2);

    currentTime = 1_000;
    await expect(collectGateway(gateway.stream(noFallback))).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "response.completed", provider: "mock" })
      ])
    );
    expect(calls).toBe(3);
  });

  it("releases a half-open probe when its stream consumer stops early", async () => {
    let calls = 0;
    let currentTime = 0;
    const recovering: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        calls += 1;
        if (calls === 1) {
          throw new GatewayRunError("PROVIDER_ERROR", "mock", "Unavailable", true);
        }
        if (calls === 2) {
          yield { type: "text.delta", delta: "probe" };
          return;
        }
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: 10, outputTokens: 2 }
        };
      }
    };
    const gateway = new ModelGateway([recovering], router([entry()]), [], {
      maxAttemptsPerRoute: 1,
      circuitFailureThreshold: 1,
      circuitOpenMs: 1_000,
      now: () => currentTime
    });
    const noFallback = request({
      routing: { ...request().routing, fallback_allowed: false }
    });

    await expect(collectGateway(gateway.stream(noFallback))).rejects.toMatchObject({
      code: "PROVIDER_ERROR"
    });
    currentTime = 1_000;
    const probe = gateway.stream(noFallback);
    await expect(probe.next()).resolves.toMatchObject({ value: { type: "route.selected" } });
    await expect(probe.next()).resolves.toEqual({
      done: false,
      value: { type: "text.delta", delta: "probe" }
    });
    await probe.return(undefined);

    await expect(collectGateway(gateway.stream(noFallback))).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "response.completed", provider: "mock" })
      ])
    );
    expect(calls).toBe(3);
  });

  it("fails closed when no adapter matches the selected registry model", async () => {
    const gateway = new ModelGateway(
      [new MockProviderAdapter()],
      router([entry({ model_id: "different-model" })])
    );
    await expect(collectGateway(gateway.stream(request()))).rejects.toMatchObject({
      code: "ROUTE_UNAVAILABLE",
      retryable: false
    });
  });

  it("rejects provider events emitted after completion", async () => {
    const invalid: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1 }
        };
        yield { type: "text.delta", delta: "late" };
      }
    };
    const gateway = new ModelGateway([invalid], router([entry()]));

    await expect(collectGateway(gateway.stream(request()))).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: false
    });
  });

  it("rejects a completion identity that differs from the registry route", async () => {
    const mismatched: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        yield {
          type: "response.completed",
          provider: "mock",
          model: "different-model",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1 }
        };
      }
    };
    const gateway = new ModelGateway([mismatched], router([entry()]));

    await expect(collectGateway(gateway.stream(request()))).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: false
    });
  });

  it("rejects invalid provider token usage", async () => {
    const invalidUsage: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: -1, outputTokens: 1 }
        };
      }
    };
    const gateway = new ModelGateway([invalidUsage], router([entry()]));

    await expect(collectGateway(gateway.stream(request()))).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
      retryable: false
    });
  });

  it("keeps cost unknown when the provider omits streaming usage", async () => {
    const noUsage: ModelProviderAdapter = {
      id: "mock",
      modelId: "manager-b0.1",
      stream: async function* () {
        await Promise.resolve();
        yield {
          type: "response.completed",
          provider: "mock",
          model: "manager-b0.1",
          finishReason: "stop",
          usage: { inputTokens: null, outputTokens: null }
        };
      }
    };
    const gateway = new ModelGateway([noUsage], router([entry()]));
    const events = await collectGateway(gateway.stream(request()));

    expect(events.at(-1)).toMatchObject({
      type: "response.completed",
      usage: { inputTokens: null, outputTokens: null },
      calculatedCost: null
    });
  });
});

describe("OpenAICompatibleAdapter", () => {
  it.each(["low", "medium", "high"] as const)(
    "passes native reasoning effort %s without changing the token limit",
    async (effort) => {
      let sent: Record<string, unknown> = {};
      const adapter = new OpenAICompatibleAdapter({
        id: "fixture",
        baseUrl: "https://provider.example/v1",
        apiKey: "fixture-key",
        model: "gpt-5.1",
        fetchImplementation: (_url, init) => {
          if (typeof init?.body !== "string") throw new Error("Expected JSON body");
          sent = JSON.parse(init.body) as Record<string, unknown>;
          return Promise.resolve(
            new Response(
              'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
            )
          );
        }
      });
      await collectProvider(
        adapter.stream(
          request({
            constraints: { timeout_ms: 1000, max_output_tokens: 500, reasoning_effort: effort }
          }),
          new AbortController().signal
        )
      );
      expect(sent.reasoning_effort).toBe(effort);
      expect(sent.max_tokens).toBe(500);
    }
  );
  it("parses text, usage and model from an SSE response", async () => {
    let authorization = "";
    const adapter = new OpenAICompatibleAdapter({
      id: "primary",
      baseUrl: "https://provider.example/v1/",
      apiKey: "test-key",
      model: "requested-model",
      fetchImplementation: (_input, init) => {
        authorization = new Headers(init?.headers).get("authorization") ?? "";
        return Promise.resolve(
          new Response(
            [
              'data: {"model":"resolved-model","choices":[{"delta":{"content":"Привет"},"finish_reason":null}]}',
              'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2}}',
              "data: [DONE]",
              ""
            ].join("\n\n"),
            { status: 200, headers: { "content-type": "text/event-stream" } }
          )
        );
      }
    });

    const events = await collectProvider(adapter.stream(request(), new AbortController().signal));
    expect(authorization).toBe("Bearer test-key");
    expect(events).toEqual([
      { type: "text.delta", delta: "Привет" },
      {
        type: "response.completed",
        provider: "primary",
        model: "resolved-model",
        finishReason: "stop",
        usage: { inputTokens: 10, outputTokens: 2 }
      }
    ]);
  });

  it("classifies retryable provider HTTP errors", async () => {
    const adapter = new OpenAICompatibleAdapter({
      id: "primary",
      baseUrl: "https://provider.example/v1",
      apiKey: "test-key",
      model: "model",
      fetchImplementation: () => Promise.resolve(new Response(null, { status: 429 }))
    });

    await expect(
      collectProvider(adapter.stream(request(), new AbortController().signal))
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", retryable: true });
  });
});

it("does not resend an external operation with an uncertain outcome to any provider", async () => {
  const calls: string[] = [];
  const failing: ModelProviderAdapter = {
    id: "external",
    modelId: "external-model",
    async *stream() {
      calls.push("external");
      await Promise.resolve();
      yield* [] as ProviderStreamEvent[];
      throw new GatewayRunError("PROVIDER_TIMEOUT", "external", "Timeout", true);
    }
  };
  const gateway = new ModelGateway(
    [failing, new MockProviderAdapter()],
    router([
      entry({ provider_id: "external", model_id: "external-model", protocol: "openai-compatible" }),
      entry()
    ]),
    ["mock"],
    { maxAttemptsPerRoute: 3, noReplayAfterDispatch: true }
  );
  const input = request();
  input.routing.preferred_provider = "external";
  input.routing.preferred_model_alias = "external-model";
  await expect(collectGateway(gateway.stream(input))).rejects.toMatchObject({
    code: "PROVIDER_TIMEOUT"
  });
  expect(calls).toEqual(["external"]);
});

it("selects a configured model and enforces a provider-wide admission limit", async () => {
  const calls: string[] = [];
  const adapter = (modelId: string): ModelProviderAdapter => ({
    id: "external",
    modelId,
    async *stream() {
      calls.push(modelId);
      await Promise.resolve();
      yield {
        type: "response.completed",
        provider: "external",
        model: modelId,
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1 }
      };
    }
  });
  const gateway = new ModelGateway(
    [adapter("a"), adapter("b")],
    router([
      entry({ provider_id: "external", model_id: "a", protocol: "openai-compatible" }),
      entry({ provider_id: "external", model_id: "b", protocol: "openai-compatible" }),
      entry({
        provider_id: "external",
        model_id: "unconfigured",
        protocol: "openai-compatible",
        quality_tier: 5
      })
    ]),
    [],
    { providerRequestsPerMinute: 1, now: () => 1000 }
  );
  const input = request();
  input.routing.preferred_provider = "external";
  input.routing.preferred_model_alias = "b";
  expect((await collectGateway(gateway.stream(input))).at(-1)).toMatchObject({ model: "b" });
  input.routing.preferred_model_alias = "a";
  await expect(collectGateway(gateway.stream(input))).rejects.toMatchObject({
    code: "ROUTE_UNAVAILABLE"
  });
  expect(calls).toEqual(["b"]);
});

it("admits another request during retry backoff and preserves the provider rate limit", async () => {
  let calls = 0;
  const adapter: ModelProviderAdapter = {
    id: "external",
    modelId: "a",
    async *stream() {
      await Promise.resolve();
      if (++calls === 1) throw new GatewayRunError("PROVIDER_ERROR", "external", "temporary", true);
      yield {
        type: "response.completed",
        provider: "external",
        model: "a",
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1 }
      };
    }
  };
  const input = request();
  input.routing.preferred_provider = "external";
  input.routing.preferred_model_alias = "a";
  input.routing.fallback_allowed = false;
  const gateway: ModelGateway = new ModelGateway(
    [adapter],
    router([entry({ provider_id: "external", model_id: "a", protocol: "openai-compatible" })]),
    [],
    {
      providerMaxConcurrent: 1,
      providerRequestsPerMinute: 3,
      maxAttemptsPerRoute: 2,
      now: () => 1000,
      sleep: async () => {
        await collectGateway(
          gateway.stream({ ...input, run_id: "other", idempotency_key: "other" })
        );
      }
    }
  );
  await collectGateway(gateway.stream(input));
  expect(calls).toBe(3);
  await expect(collectGateway(gateway.stream(input))).rejects.toMatchObject({
    code: "ROUTE_UNAVAILABLE"
  });
  expect(calls).toBe(3);
});

it("preserves the only rate slot when cancelled at route selection", async () => {
  const input = request();
  input.routing.preferred_provider = "external";
  input.routing.preferred_model_alias = "a";
  input.routing.fallback_allowed = false;
  const adapter: ModelProviderAdapter = {
    id: "external",
    modelId: "a",
    async *stream() {
      await Promise.resolve();
      yield {
        type: "response.completed",
        provider: "external",
        model: "a",
        finishReason: "stop",
        usage: { inputTokens: 1, outputTokens: 1 }
      };
    }
  };
  const gateway = new ModelGateway(
    [adapter],
    router([entry({ provider_id: "external", model_id: "a", protocol: "openai-compatible" })]),
    [],
    { providerRequestsPerMinute: 1, now: () => 1000 }
  );
  const controller = new AbortController();
  const stream = gateway.stream(input, controller.signal);
  expect((await stream.next()).value).toMatchObject({ type: "route.selected" });
  controller.abort();
  expect((await stream.next()).value).toMatchObject({
    type: "route.failed",
    errorCode: "INTERRUPTED",
    retryable: false
  });
  await expect(stream.next()).rejects.toMatchObject({ code: "INTERRUPTED" });
  await expect(collectGateway(gateway.stream(input))).resolves.toContainEqual(
    expect.objectContaining({ type: "response.completed" })
  );
});
