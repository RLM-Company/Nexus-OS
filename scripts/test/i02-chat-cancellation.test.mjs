import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runChatCancellation } from "../i02-chat-cancellation.mjs";

const runId = "11111111-1111-4111-8111-111111111111";
const chatId = "22222222-2222-4222-8222-222222222222";
const eventsPath = "/api/v1/chat-runs/" + runId + "/events";
const frame = (type, data) =>
  "event: " + type + "\r\ndata: " + JSON.stringify({ type, data }) + "\r\n\r\n";

const fixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kosmora-i02-"));
  const directory = path.join(root, "receipt");
  return {
    directory,
    env: {
      COSMORA_CHAT_CANCEL_ACCEPTANCE: "RUN_ONE_BOUNDED_CHAT_CANCELLATION",
      COSMORA_CANDIDATE_SHA: "a".repeat(40),
      COSMORA_APPROVAL_REF: "synthetic-approval",
      COSMORA_OWNER_SESSION_TOKEN: "synthetic-private-session",
      COSMORA_ACCEPTANCE_DIR: directory
    },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true })
  };
};

const transport = (options = {}) => {
  const calls = [];
  let cancelCalls = 0;
  const fetch = async (url, init) => {
    calls.push([init.method, url.pathname]);
    switch (url.pathname) {
      case "/api/v1/model-runtime":
        return Response.json({
          mode: "openai-compatible",
          provider: "fixture",
          model: "fixture-model",
          registry_version: "fixture-registry",
          credential_configured: true,
          fallback_to_mock: false,
          max_attempts_per_route: 1,
          max_output_tokens: 512,
          ...options.runtime
        });
      case "/api/v1/operations/status":
        return Response.json({ process_stop: null });
      case "/api/v1/personal-settings/privacy":
        return Response.json({ ready: true, lifecycle: "active" });
      case "/api/v1/chats":
        return Response.json({ chat: { id: chatId }, run_id: runId, stream_url: eventsPath });
      case eventsPath: {
        const first = frame("message.delta", { run_id: runId, delta: "synthetic output" });
        const last = frame("run.cancelled", { run_id: runId });
        const stream = new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode(first.slice(0, -1)));
            controller.enqueue(encoder.encode(first.slice(-1) + last));
            controller.close();
          }
        });
        return new Response(stream, { headers: { "content-type": "text/event-stream" } });
      }
      case "/api/v1/chat-runs/" + runId + "/cancel":
        cancelCalls++;
        return options.cancelConflict
          ? Response.json({}, { status: 409 })
          : Response.json({ run_id: runId, status: "cancelled" });
      case "/api/v1/chats/" + chatId:
        return Response.json({
          messages: [
            { role: "assistant", run_id: runId, status: options.persistedStatus ?? "cancelled" }
          ]
        });
      default:
        throw Error("Unexpected route");
    }
  };
  return { fetch, calls, cancelCalls: () => cancelCalls };
};

test("no explicit cancellation approval means no request or receipt", async () => {
  const f = fixture();
  const t = transport();
  try {
    await assert.rejects(
      runChatCancellation({ ...f.env, COSMORA_CHAT_CANCEL_ACCEPTANCE: "" }, t.fetch),
      /CANCEL_OPT_IN_REQUIRED/
    );
    assert.equal(t.calls.length, 0);
    assert.equal(fs.existsSync(f.directory), false);
  } finally {
    f.cleanup();
  }
});

test("split CRLF SSE, first delta, one cancellation and persisted terminal status", async () => {
  const f = fixture();
  const t = transport();
  try {
    const report = await runChatCancellation(f.env, t.fetch);
    assert.equal(report.ok, true);
    assert.equal(report.first_delta, true);
    assert.equal(t.cancelCalls(), 1);
    assert.equal(t.calls.filter(([method]) => method === "POST").length, 2);
    const raw = fs.readFileSync(path.join(f.directory, "report.json"), "utf8");
    assert.equal(raw.includes(f.env.COSMORA_OWNER_SESSION_TOKEN), false);
    assert.equal(raw.includes("synthetic output"), false);
    await assert.rejects(runChatCancellation(f.env, t.fetch), /EEXIST/);
    assert.equal(t.cancelCalls(), 1);
  } finally {
    f.cleanup();
  }
});

test("mock fallback is refused before dispatch", async () => {
  const f = fixture();
  const t = transport({ runtime: { fallback_to_mock: true } });
  try {
    const report = await runChatCancellation(f.env, t.fetch);
    assert.equal(report.ok, false);
    assert.equal(report.error, "REAL_MODEL_REQUIRED");
    assert.equal(report.dispatch_attempted, false);
    assert.equal(t.calls.length, 1);
  } finally {
    f.cleanup();
  }
});

test("terminal race and inconsistent persisted result fail closed without retries", async () => {
  for (const options of [{ cancelConflict: true }, { persistedStatus: "completed" }]) {
    const f = fixture();
    const t = transport(options);
    try {
      const report = await runChatCancellation(f.env, t.fetch);
      assert.equal(report.ok, false);
      assert.equal(report.error, options.cancelConflict ? "HTTP_409" : "CANCEL_NOT_PERSISTED");
      assert.equal(t.cancelCalls(), 1);
      assert.equal(t.calls.filter(([method]) => method === "POST").length, 2);
    } finally {
      f.cleanup();
    }
  }
});
