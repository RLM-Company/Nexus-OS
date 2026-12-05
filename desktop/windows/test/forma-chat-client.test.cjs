"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { createFormaChatClient } = require("../forma-chat-client.cjs");
const expected = { owner: "owner-a", origin: "https://kosmora.invalid" };
const ack = () =>
  new Response(
    JSON.stringify({
      chat: { id: "chat-a" },
      run_id: "run-a",
      stream_url: "/api/v1/chat-runs/run-a/events"
    }),
    { status: 201, headers: { "content-type": "application/json" } }
  );
const state = () => ({
  pending: {
    path: "/api/v1/chats",
    body: { initial_message: "Только эта модель", client_message_id: "message-1" }
  }
});
test("lost admission response reuses the saved ID; a cached answer causes no new request", async () => {
  let admissions = 0,
    streams = 0;
  const ids = new Set(),
    s = state();
  const client = createFormaChatClient({
    expected,
    identity: async () => expected,
    fetch: async (url, options) => {
      assert.ok(url.startsWith(expected.origin));
      if (url.endsWith("/chats")) {
        admissions++;
        ids.add(JSON.parse(options.body).client_message_id);
        if (admissions === 1) throw Error("lost response");
        return ack();
      }
      streams++;
      return new Response(
        'data: {"type":"message.delta","data":{"delta":"ГОТОВО"}}\n\ndata: {"type":"run.completed","data":{}}\n\n',
        { headers: { "content-type": "text/event-stream" } }
      );
    }
  });
  await assert.rejects(
    client.turn(s, () => {}, new AbortController().signal),
    /lost response/
  );
  assert.equal(s.pending.run_id, undefined);
  const result = await client.turn(s, () => {}, new AbortController().signal);
  assert.equal(result, "ГОТОВО");
  assert.equal(await client.turn(s, () => {}, new AbortController().signal), result);
  assert.equal(ids.size, 1);
  assert.equal(admissions, 2);
  assert.equal(streams, 1);
});
test("UTF-8 and CRLF event boundaries can split at every byte", async () => {
  const bytes = Buffer.from(
    'data: {"type":"message.delta","data":{"delta":"Кратер 🌙"}}\r\n\r\ndata: {"type":"run.completed","data":{}}\r\n\r\n'
  );
  const client = createFormaChatClient({
    expected,
    identity: async () => expected,
    fetch: async (url) =>
      url.endsWith("/chats")
        ? ack()
        : new Response(
            new ReadableStream({
              start(controller) {
                for (const b of bytes) controller.enqueue(Uint8Array.of(b));
                controller.close();
              }
            }),
            { headers: { "content-type": "text/event-stream" } }
          )
  });
  assert.equal(await client.turn(state(), () => {}, new AbortController().signal), "Кратер 🌙");
});
test("foreign stream URLs, redirects and identity changes never dispatch another recipient", async () => {
  let calls = 0;
  const client = createFormaChatClient({
    expected,
    identity: async () => expected,
    fetch: async () => {
      calls++;
      return new Response(
        JSON.stringify({
          chat: { id: "chat-a" },
          run_id: "run-a",
          stream_url: "https://foreign.invalid"
        }),
        { headers: { "content-type": "application/json" } }
      );
    }
  });
  await assert.rejects(
    client.turn(state(), () => {}, new AbortController().signal),
    /INVALID/
  );
  assert.equal(calls, 1);
  const wrong = createFormaChatClient({
    expected,
    identity: async () => ({ ...expected, owner: "owner-b" }),
    fetch: async () => {
      throw Error("must not fetch");
    }
  });
  await assert.rejects(
    wrong.turn(state(), () => {}, new AbortController().signal),
    /ACCESS_DENIED/
  );
  const redirected = createFormaChatClient({
    expected,
    identity: async () => expected,
    fetch: async () =>
      new Response(null, { status: 302, headers: { location: "https://foreign.invalid" } })
  });
  await assert.rejects(
    redirected.turn(state(), () => {}, new AbortController().signal),
    /ACCESS_DENIED/
  );
});
test("cancelling an active turn cancels that exact provider run", async () => {
  const controller = new AbortController();
  let cancelled = 0,
    started;
  const ready = new Promise((resolve) => (started = resolve));
  const client = createFormaChatClient({
    expected,
    identity: async () => expected,
    fetch: async (url, options) => {
      if (url.endsWith("/chats")) return ack();
      if (url.endsWith("/cancel")) {
        assert.equal(url, expected.origin + "/api/v1/chat-runs/run-a/cancel");
        cancelled++;
        return new Response("{}", { headers: { "content-type": "application/json" } });
      }
      return new Response(
        new ReadableStream({
          start(stream) {
            options.signal.addEventListener("abort", () => stream.error(Error("cancelled")), {
              once: true
            });
            started();
          }
        }),
        { headers: { "content-type": "text/event-stream" } }
      );
    }
  });
  const task = client.turn(state(), () => {}, controller.signal);
  await ready;
  controller.abort();
  await assert.rejects(task);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled, 1);
});
test("a failed provider result is retained as a failed pending turn", async () => {
  const s = state();
  const client = createFormaChatClient({
    expected,
    identity: async () => expected,
    fetch: async (url) =>
      url.endsWith("/chats")
        ? ack()
        : new Response('data: {"type":"run.failed","data":{"error_code":"UPSTREAM"}}\n\n', {
            headers: { "content-type": "text/event-stream" }
          })
  });
  await assert.rejects(
    client.turn(s, () => {}, new AbortController().signal),
    /RUN_FAILED/
  );
  assert.equal(s.pending.failed, true);
});
