import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { URL } from "node:url";
import {
  acceptanceConfiguration,
  acceptanceStreamData,
  runLiveAcceptance
} from "../live-ai-work-acceptance.mjs";
const optIn = "RUN_FIVE_BOUNDED_MODEL_REQUESTS";
test("unwraps the real SSE envelope and rejects mismatched run identity or mock completion", () => {
  const frame = (type, data) => JSON.stringify({ type, data });
  assert.equal(
    acceptanceStreamData(
      "message.delta",
      frame("message.delta", { run_id: "run", delta: "text" }),
      "run"
    ).delta,
    "text"
  );
  assert.throws(
    () =>
      acceptanceStreamData(
        "run.completed",
        frame("run.completed", { run_id: "other", provider: "external", model_resolved: "real" }),
        "run"
      ),
    /WRONG_STREAM_RUN/
  );
  assert.throws(
    () =>
      acceptanceStreamData(
        "run.completed",
        frame("run.completed", { run_id: "run", provider: "mock", model_resolved: "mock" }),
        "run"
      ),
    /MOCK_RESULT_REJECTED/
  );
  assert.throws(
    () =>
      acceptanceStreamData(
        "run.completed",
        JSON.stringify({ run_id: "run", provider: "external" }),
        "run"
      ),
    /INVALID_STREAM_ENVELOPE/
  );
});
const fixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosmora-live-guards-"));
  const directory = path.join(root, "receipt");
  return {
    root,
    directory,
    env: {
      COSMORA_LIVE_ACCEPTANCE: optIn,
      COSMORA_OWNER_SESSION_TOKEN: "synthetic-test-session",
      COSMORA_ACCEPTANCE_DIR: directory
    },
    cleanup() {
      if (fs.existsSync(path.join(directory, "report.json")))
        fs.unlinkSync(path.join(directory, "report.json"));
      if (fs.existsSync(directory)) fs.rmdirSync(directory);
      fs.rmdirSync(root);
    }
  };
};
test("no explicit paid opt-in means no filesystem receipt and no network call", async () => {
  let calls = 0;
  await assert.rejects(
    runLiveAcceptance({}, () => {
      calls++;
      throw Error("Unexpected network");
    }),
    /OPT_IN_REQUIRED/
  );
  assert.equal(calls, 0);
});
test("rejects remote, credential-bearing, non-origin and HTTPS URLs before a session can be sent", () => {
  const f = fixture();
  try {
    for (const origin of [
      "https://example.org",
      "http://127.0.0.1.evil.test",
      "http://user:password@127.0.0.1:3100",
      "http://127.0.0.1:3100/path",
      "http://127.0.0.1:3100/?x=1",
      "https://localhost"
    ])
      assert.throws(
        () => acceptanceConfiguration({ ...f.env, COSMORA_API_ORIGIN: origin }),
        /LOOPBACK_API_REQUIRED/
      );
    assert.equal(fs.existsSync(f.directory), false);
  } finally {
    f.cleanup();
  }
});
test("rejects malformed session tokens and relative report paths without exposing their values", () => {
  const f = fixture();
  try {
    assert.throws(
      () => acceptanceConfiguration({ ...f.env, COSMORA_OWNER_SESSION_TOKEN: "PRIVATE\nTOKEN" }),
      { message: "VERIFIED_SESSION_REQUIRED" }
    );
    assert.throws(
      () => acceptanceConfiguration({ ...f.env, COSMORA_ACCEPTANCE_DIR: "relative" }),
      /ABSOLUTE_NEW_REPORT_DIRECTORY_REQUIRED/
    );
  } finally {
    f.cleanup();
  }
});
test("an existing receipt directory blocks all redispatch across process restarts", async () => {
  const f = fixture();
  let calls = 0;
  fs.mkdirSync(f.directory);
  try {
    await assert.rejects(
      runLiveAcceptance(f.env, () => {
        calls++;
        throw Error("Unexpected network");
      }),
      /EEXIST/
    );
    assert.equal(calls, 0);
  } finally {
    f.cleanup();
  }
});
for (const [name, runtime, error] of [
  ["mock provider", { mode: "mock", provider: "mock" }, "REAL_MODEL_REQUIRED"],
  [
    "multiple attempts",
    {
      mode: "openai-compatible",
      provider: "fixture",
      credential_configured: true,
      fallback_to_mock: false,
      max_attempts_per_route: 2,
      max_output_tokens: 1000
    },
    "SINGLE_ATTEMPT_REQUIRED"
  ]
])
  test(
    "refuses " + name + " before any generation and produces a redacted failure report",
    async () => {
      const f = fixture();
      const requests = [];
      try {
        const result = await runLiveAcceptance(f.env, (url) => {
          requests.push(String(url));
          return Promise.resolve(
            new globalThis.Response(JSON.stringify(runtime), {
              headers: { "content-type": "application/json" }
            })
          );
        });
        assert.equal(result.ok, false);
        assert.equal(result.error, error);
        assert.equal(requests.length, 1);
        assert.equal(new URL(requests[0]).pathname, "/api/v1/model-runtime");
        assert.equal(
          fs
            .readFileSync(path.join(f.directory, "report.json"), "utf8")
            .includes(f.env.COSMORA_OWNER_SESSION_TOKEN),
          false
        );
      } finally {
        f.cleanup();
      }
    }
  );

test("completed chat replay requires HTTP 200 and preserves the exact run identity", async () => {
  const f = fixture();
  const posts = [];
  const chatId = "fixture-chat";
  const runId = "fixture-run";
  let initial;
  const accepted = {
    chat: { id: chatId },
    run_id: runId,
    stream_url: "/api/v1/chat-runs/" + runId + "/events"
  };
  try {
    const result = await runLiveAcceptance(f.env, async (url, init) => {
      const route = url.pathname;
      if (route === "/api/v1/model-runtime")
        return Response.json({
          mode: "openai-compatible",
          provider: "fixture",
          credential_configured: true,
          fallback_to_mock: false,
          max_attempts_per_route: 1,
          max_output_tokens: 1200
        });
      if (route === "/api/v1/operations/status") return Response.json({ process_stop: null });
      if (route === "/api/v1/personal-settings/privacy")
        return Response.json({ ready: true, lifecycle: "active" });
      if (route === "/api/v1/chats" && init.method === "POST") {
        const body = JSON.parse(init.body);
        posts.push(body);
        if (!initial) {
          initial = body;
          return Response.json(accepted, { status: 201 });
        }
        assert.deepEqual(body, initial);
        return Response.json(accepted, { status: 200 });
      }
      if (route === accepted.stream_url) {
        const data = { run_id: runId, provider: "fixture", model_resolved: "real" };
        const frame = JSON.stringify({ type: "run.completed", data });
        return new Response("event: run.completed\ndata: " + frame + "\n\n", {
          headers: { "content-type": "text/event-stream" }
        });
      }
      if (route === "/api/v1/chats/" + chatId) {
        const content = initial.attachments[0].content;
        const marker = content.match(/marker=(KOSMORA_[a-f0-9]+)/)[1];
        return Response.json({
          messages: [
            { role: "user", attachments: initial.attachments },
            {
              role: "assistant",
              run_id: runId,
              status: "completed",
              content: JSON.stringify({ marker, sum: 42, deadline: "2030-02-17" })
            }
          ]
        });
      }
      if (route === "/api/v1/chats/" + chatId + "/messages")
        return Response.json({}, { status: 503 });
      throw Error("Unexpected route");
    });
    assert.equal(result.error, "HTTP_503");
    assert.equal(posts.length, 2);
    assert.ok(result.phases.some((p) => p.name === "chat_attachment_and_exact_replay"));
  } finally {
    f.cleanup();
  }
});

test("work-only opt-in is explicit and cannot silently dispatch chat", async () => {
  const f = fixture();
  const calls = [];
  const env = { ...f.env, COSMORA_ACCEPTANCE_SCOPE: "work-only" };
  try {
    assert.throws(() => acceptanceConfiguration(env), /LIVE_ACCEPTANCE_OPT_IN_REQUIRED/);
    const result = await runLiveAcceptance(
      { ...env, COSMORA_LIVE_ACCEPTANCE: "RUN_THREE_BOUNDED_WORK_REQUESTS" },
      async (url, init) => {
        calls.push(url.pathname);
        if (url.pathname === "/api/v1/model-runtime")
          return Response.json({
            mode: "openai-compatible",
            provider: "fixture",
            credential_configured: true,
            fallback_to_mock: false,
            max_attempts_per_route: 1,
            max_output_tokens: 1200
          });
        if (url.pathname === "/api/v1/operations/status")
          return Response.json({ process_stop: null });
        if (url.pathname === "/api/v1/personal-settings/privacy")
          return Response.json({ ready: true, lifecycle: "active" });
        assert.equal(url.pathname, "/api/v1/projects/empty");
        assert.equal(init.method, "POST");
        return Response.json({}, { status: 503 });
      }
    );
    assert.equal(result.error, "HTTP_503");
    assert.equal(result.max_model_requests, 3);
    assert.deepEqual(result.chat_runs, []);
    assert.equal(
      calls.some((route) => route.includes("/chats")),
      false
    );
    assert.ok(result.phases.some((p) => p.name === "work_only_chat_not_dispatched"));
  } finally {
    f.cleanup();
  }
});
