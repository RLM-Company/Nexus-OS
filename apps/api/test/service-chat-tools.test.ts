import { expect, it } from "vitest";
import type { ModelRequest } from "@cosmora/contracts";
import type { ModelGatewayStreamEvent, ModelGateway } from "@cosmora/model-gateway";
import {
  streamWithServices,
  servicesForChat,
  type ProjectServiceTool
} from "../src/integrations/chat-tools.js";
const request: ModelRequest = {
  request_id: "request",
  run_id: "run",
  project_id: "project",
  agent_id: "agent",
  role: "manager",
  task_type: "project_chat",
  messages: [{ role: "user", content: "Find my plan" }],
  constraints: { timeout_ms: 5000, max_output_tokens: 100 },
  routing: {
    preferred_provider: "mock",
    preferred_model_alias: "manager",
    required_features: ["streaming"],
    fallback_allowed: false,
    confidential: false,
    estimated_input_tokens: 10,
    max_cost: null,
    optimize_for: "balanced"
  },
  idempotency_key: "request"
};
const route = {
  attempt: 0,
  registry_version: "fixture",
  provider_id: "mock",
  model_id: "fixture",
  estimated_input_tokens: 10,
  max_output_tokens: 100,
  estimated_cost: null
};
const complete = (tool: boolean): ModelGatewayStreamEvent => ({
  type: "response.completed",
  provider: "mock",
  model: "fixture",
  finishReason: tool ? "tool_calls" : "stop",
  route,
  usage: { inputTokens: 10, outputTokens: 5 },
  calculatedCost: null
});
const tool = (invoke: ProjectServiceTool["invoke"]): ProjectServiceTool => ({
  definition: {
    type: "function",
    function: { name: "service_gmail_search", parameters: { type: "object" } }
  },
  invoke
});
const collect = async (iterable: AsyncIterable<ModelGatewayStreamEvent>) => {
  const events = [];
  for await (const event of iterable) events.push(event);
  return events;
};

it("ranks only authorized proposals by the latest user task, without forwarding internal hints", async () => {
  const native = tool(() => Promise.reject(Error("not called")));
  const proposal = (method: string): ProjectServiceTool => ({
    ...native,
    proposalTarget: { path: "/orders", method },
    definition: {
      type: "function",
      function: { name: "orders_" + method, parameters: { type: "object" } }
    }
  });
  const tools = [proposal("POST"), native, proposal("GET")];
  const gateway: Pick<ModelGateway, "stream" | "assertRoute"> = {
    assertRoute() {},
    async *stream(value) {
      await Promise.resolve();
      expect(value.tools?.map((item) => item.function.name)).toEqual([
        "orders_GET",
        "service_gmail_search",
        "orders_POST"
      ]);
      expect(JSON.stringify(value.tools)).not.toContain("proposalTarget");
      yield { type: "route.selected", route };
      yield { type: "text.delta", delta: "OK" };
      yield complete(false);
    }
  };
  await collect(
    streamWithServices(
      gateway,
      {
        ...request,
        messages: [
          { role: "user", content: "Создай заказ" },
          { role: "user", content: "Только покажи заказы" },
          { role: "system", content: "create order" }
        ]
      },
      tools,
      new AbortController().signal
    )
  );
  expect(tools[0]!.definition.function.name).toBe("orders_POST");
});
it("binds a proposal to the server run and blocks a second tool in the same model response", async () => {
  const run = "a0000000-0000-4000-8000-000000000001";
  const ids: string[] = [];
  const service = {
    ...tool((_args, id) => {
      ids.push(id);
      return Promise.resolve({ status: "PROPOSAL_ONLY", proposal_id: id });
    }),
    bindProposalToRun: true
  };
  let round = 0;
  const gateway: Pick<ModelGateway, "stream" | "assertRoute"> = {
    assertRoute() {},
    async *stream(value) {
      await Promise.resolve();
      yield { type: "route.selected", route };
      if (round++ === 0) {
        for (const id of ["choice_1", "choice_2"])
          yield { type: "tool.call", id, name: "service_gmail_search", arguments: "{}" };
        yield complete(true);
      } else {
        expect(JSON.parse(value.messages.at(-1)!.content)).toMatchObject({ status: "BLOCKED" });
        yield { type: "text.delta", delta: "Review" };
        yield complete(false);
      }
    }
  };
  const scoped = servicesForChat(
    { forChat: () => [service] },
    { getChat: () => ({ project_id: "project", confidential: false }) },
    "owner",
    "chat"
  );
  await collect(
    streamWithServices(gateway, { ...request, run_id: run }, scoped, new AbortController().signal)
  );
  expect(ids).toEqual([run]);
});
it("keeps opted-in project tools out of the owner's personal chat", () => {
  const access = { forChat: () => [tool(() => Promise.resolve({ status: "EXECUTED" }))] };
  const store = {
    getChat: (id: string) => ({
      project_id: id === "personal" ? null : "project",
      confidential: false
    })
  };
  expect(servicesForChat(access, store, "owner", "personal")).toEqual([]);
  expect(servicesForChat(access, store, "owner", "project-chat")).toHaveLength(1);
});

it("fences a project chat that is moved or made confidential during work", async () => {
  let confidential = false,
    project = "one",
    calls = 0;
  const store = { getChat: () => ({ project_id: project, confidential }) },
    access = {
      forChat: () => [
        tool(() => {
          calls++;
          return Promise.resolve({ status: "EXECUTED" });
        })
      ]
    };
  const selected = servicesForChat(access, store, "owner", "chat");
  expect(selected).toHaveLength(1);
  project = "two";
  await expect(selected[0]!.invoke({}, "request")).rejects.toThrow("SERVICE_CHAT_CHANGED");
  expect(calls).toBe(0);
  confidential = true;
  expect(servicesForChat(access, store, "owner", "chat")).toEqual([]);
});
it("returns a native receipt to the model and numbers each paid turn independently", async () => {
  const requests: ModelRequest[] = [],
    ids: string[] = [];
  const gateway: Pick<ModelGateway, "stream" | "assertRoute"> = {
    assertRoute() {},
    async *stream(value) {
      await Promise.resolve();
      requests.push(value);
      yield { type: "route.selected", route };
      if (requests.length === 1) {
        yield {
          type: "tool.call",
          id: "call_1",
          name: "service_gmail_search",
          arguments: '{"query":"plan"}'
        };
        yield complete(true);
      } else {
        expect(value.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "call_1" });
        expect(JSON.parse(value.messages.at(-1)!.content)).toMatchObject({
          status: "EXECUTED",
          result: { id: "message-17" }
        });
        yield { type: "text.delta", delta: "Found message-17" };
        yield complete(false);
      }
    }
  };
  const events = await collect(
    streamWithServices(
      gateway,
      request,
      [
        tool(async (args, id) => {
          await Promise.resolve();
          expect(args).toEqual({ query: "plan" });
          ids.push(id);
          return { status: "EXECUTED", operation_id: "receipt", result: { id: "message-17" } };
        })
      ],
      new AbortController().signal
    )
  );
  expect(events.filter((e) => e.type === "route.selected").map((e) => e.route.attempt)).toEqual([
    0, 1
  ]);
  expect(events.filter((e) => e.type === "response.completed").map((e) => e.route.attempt)).toEqual(
    [0, 1]
  );
  expect(requests[1]!.request_id).not.toBe(request.request_id);
  expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/u);
  expect(requests[1]!.routing.estimated_input_tokens).toBeGreaterThan(
    request.routing.estimated_input_tokens
  );
});
it("does not bypass an owner confirmation and skips other calls in the same batch", async () => {
  let rounds = 0,
    calls = 0;
  const gateway: Pick<ModelGateway, "stream" | "assertRoute"> = {
    assertRoute() {},
    async *stream(value) {
      await Promise.resolve();
      rounds++;
      yield { type: "route.selected", route };
      if (rounds === 1) {
        for (const id of ["first", "second"])
          yield {
            type: "tool.call",
            id,
            name: "service_gmail_search",
            arguments: '{"query":"plan"}'
          };
        yield complete(true);
      } else {
        expect((JSON.parse(value.messages.at(-1)!.content) as { status: string }).status).toBe(
          "BLOCKED"
        );
        yield { type: "text.delta", delta: "Please confirm receipt-1" };
        yield complete(false);
      }
    }
  };
  await collect(
    streamWithServices(
      gateway,
      request,
      [
        tool(() => {
          calls++;
          return Promise.resolve({ status: "WAITING_CONFIRMATION", operation_id: "receipt-1" });
        })
      ],
      new AbortController().signal
    )
  );
  expect(calls).toBe(1);
});
it("fails before dispatch for an unsupported tool route and never claims a search", async () => {
  let dispatched = 0;
  const gateway: Pick<ModelGateway, "stream" | "assertRoute"> = {
    assertRoute() {
      throw Error("NO_TOOL_ROUTE");
    },
    async *stream() {
      await Promise.resolve();
      dispatched++;
      yield complete(false);
    }
  };
  await expect(
    collect(
      streamWithServices(
        gateway,
        request,
        [tool(() => Promise.resolve({ status: "EXECUTED" }))],
        new AbortController().signal
      )
    )
  ).rejects.toThrow("NO_TOOL_ROUTE");
  expect(dispatched).toBe(0);
});
it("marks oversized results explicitly instead of silently truncating source data", async () => {
  let rounds = 0;
  const gateway: Pick<ModelGateway, "stream" | "assertRoute"> = {
    assertRoute() {},
    async *stream(value) {
      await Promise.resolve();
      rounds++;
      yield { type: "route.selected", route };
      if (rounds === 1) {
        yield {
          type: "tool.call",
          id: "one",
          name: "service_gmail_search",
          arguments: '{"query":"plan"}'
        };
        yield complete(true);
      } else {
        expect(JSON.parse(value.messages.at(-1)!.content)).toMatchObject({
          status: "RESULT_TOO_LARGE",
          operation_id: "receipt"
        });
        yield { type: "text.delta", delta: "Please narrow the search" };
        yield complete(false);
      }
    }
  };
  await collect(
    streamWithServices(
      gateway,
      request,
      [
        tool(() =>
          Promise.resolve({
            status: "EXECUTED",
            operation_id: "receipt",
            result: "я".repeat(20000)
          })
        )
      ],
      new AbortController().signal
    )
  );
});
it("does not dispatch another source after cancellation", async () => {
  const controller = new AbortController();
  let calls = 0;
  const gateway: Pick<ModelGateway, "stream" | "assertRoute"> = {
    assertRoute() {},
    async *stream() {
      await Promise.resolve();
      yield { type: "route.selected", route };
      yield {
        type: "tool.call",
        id: "one",
        name: "service_gmail_search",
        arguments: '{"query":"plan"}'
      };
      yield complete(true);
    }
  };
  await expect(
    collect(
      streamWithServices(
        gateway,
        request,
        [
          tool(() => {
            calls++;
            controller.abort(Error("cancelled"));
            return Promise.resolve({ status: "EXECUTED" });
          })
        ],
        controller.signal
      )
    )
  ).rejects.toThrow("cancelled");
  expect(calls).toBe(1);
});
