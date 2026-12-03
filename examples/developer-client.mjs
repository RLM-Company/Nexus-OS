#!/usr/bin/env node
/* global Buffer, fetch, process, console, TextDecoder, URL, AbortSignal */
// External client example for Kosmora Developer API v1.
// Usage: node examples/developer-client.mjs [origin]
// Requires an owner session cookie in KOSMORA_OWNER_COOKIE to issue a key.
// Against a local mock API this is a fixture run; against a real origin it is live.
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { listenForTaskWebhooks } from "./developer-webhook-receiver.mjs";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:3100");
assert(
  origin.protocol === "https:" ||
    (origin.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname)),
  "Use HTTPS outside loopback."
);
const base = origin.origin + "/api/v1/developer/v1";
const cookie = process.env.KOSMORA_OWNER_COOKIE ?? "";
const projectId = process.env.KOSMORA_PROJECT_ID;
const json = (value) => JSON.stringify(value);

async function call(path, { method = "GET", token, body, headers = {} } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(!token && cookie ? { cookie } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    body: body ? json(body) : undefined
  });
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = text;
  }
  return { status: response.status, payload, text };
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const main = async () => {
  assert(
    projectId,
    "Set KOSMORA_PROJECT_ID to an existing project owned by your session. Its approval policy remains in force."
  );
  const issued = await call("/keys", {
    method: "POST",
    body: {
      scopes: [
        "chat.read",
        "chat.write",
        "tasks.read",
        "tasks.write",
        "files.read",
        "webhooks.write"
      ],
      ttl_ms: 3_600_000
    }
  });
  assert(issued.status === 200, `issue failed: ${issued.status} ${issued.text}`);
  const token = issued.payload.token;
  const keyId = issued.payload.key_id;
  console.log("key issued:", keyId, "(secret shown once)");
  let receiver;
  let webhookId;
  try {
    const webhookUrl = process.env.KOSMORA_WEBHOOK_URL;
    if (webhookUrl) {
      receiver = await listenForTaskWebhooks(Number(process.env.KOSMORA_WEBHOOK_LOCAL_PORT ?? 0));
      console.log("webhook receiver listening:", receiver.port);
      const hook = await call("/webhooks", {
        method: "POST",
        token,
        body: { url: webhookUrl, events: ["task.completed"] }
      });
      assert(hook.status === 201, `webhook subscription failed: ${hook.status}`);
      webhookId = hook.payload.subscription.webhook_id;
      receiver.configure(hook.payload.secret);
    }
    const chat = await call("/chat/completions", {
      method: "POST",
      token,
      body: { messages: [{ role: "user", content: "Сколько будет 40+2?" }] }
    });
    assert(chat.status === 200, `chat failed: ${chat.status} ${chat.text}`);
    console.log("chat answer:", chat.payload.choices?.[0]?.message?.content);

    const stream = await fetch(base + "/chat/completions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: json({ messages: [{ role: "user", content: "Посчитай 2+2" }], stream: true })
    });
    assert(stream.status === 200, `stream failed: ${stream.status}`);
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let sse = "";
    while (!sse.includes("message.delta") && sse.length < 65536) {
      const { value, done } = await reader.read();
      if (done) break;
      sse += decoder.decode(value, { stream: true });
    }
    await reader.cancel(); // explicit client-side cancellation
    assert(sse.includes("message.delta"), "chat stream had no text delta");
    console.log("stream events: delta received");

    const taskBody = {
      project_id: projectId,
      goal: "Create a file result.md with Q1=200, Q2=200 and TOTAL=400, one value per line. Verify the total.",
      client_request_id: "external-" + Date.now()
    };
    const task = await call("/tasks", { method: "POST", token, body: taskBody });
    assert(task.status === 201, `task failed: ${task.status} ${task.text}`);
    const replay = await call("/tasks", { method: "POST", token, body: taskBody });
    assert(replay.payload.task_id === task.payload.task_id, "replay created a second task");
    console.log("task replay ok:", task.payload.task_id);
    let state = task.payload;
    const deadline = Date.now() + 180_000;
    let requestedApproval = false;
    while (!["completed", "failed", "cancelled"].includes(state.status) && Date.now() < deadline) {
      if (state.execution_status === "awaiting_approval" && !requestedApproval) {
        console.log("owner approval required for Work:", state.work_id);
        requestedApproval = true;
      }
      await delay(500);
      const next = await call(`/tasks/${task.payload.task_id}`, { token });
      assert(next.status === 200, `task poll failed: ${next.status}`);
      state = next.payload;
    }
    assert(
      state.status === "completed",
      `task not completed: ${state.status}/${state.error_code ?? state.execution_status}`
    );
    assert(state.files?.length, "completed task has no downloadable file");
    const file = state.files[0];
    assert(/^[A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9]+$/.test(file.name), "unsafe filename");
    const download = await fetch(
      base + `/tasks/${state.task_id}/files/${encodeURIComponent(file.name)}`,
      {
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(15_000)
      }
    );
    assert(download.status === 200, `download failed: ${download.status}`);
    const bytes = Buffer.from(await download.arrayBuffer());
    assert(
      bytes.length === file.bytes &&
        createHash("sha256").update(bytes).digest("hex") === file.sha256,
      "download integrity mismatch"
    );
    const output = join(mkdtempSync(join(tmpdir(), "kosmora-api-result-")), file.name);
    writeFileSync(output, bytes, { flag: "wx" });
    console.log("verified result:", output, file.sha256);
    const usage = await call(`/tasks/${state.task_id}/usage`, { token });
    assert(
      usage.status === 200 && usage.payload.source === "model_usage_ledger",
      "canonical task ledger missing"
    );
    console.log("canonical task receipts:", usage.payload.usage.length);

    if (receiver && webhookId) {
      const deliveryDeadline = Date.now() + 30_000;
      let delivered;
      do {
        const journal = await call(`/webhooks/${webhookId}/deliveries`, { token });
        assert(journal.status === 200, `webhook journal failed: ${journal.status}`);
        const entry = journal.payload.deliveries.find((row) => row.task_id === state.task_id);
        assert(entry?.status !== "failed", `webhook failed: ${entry?.last_error}`);
        if (entry?.status === "delivered" && receiver.received(entry.delivery_id, state.task_id))
          delivered = entry;
        else await delay(250);
      } while (!delivered && Date.now() < deliveryDeadline);
      assert(delivered, "No verified callback matched the completed task and delivery journal");
      console.log(
        "verified outbound webhook:",
        delivered.delivery_id,
        "attempts:",
        delivered.attempt
      );
    }
  } finally {
    try {
      const revoked = await call(`/keys/${keyId}`, { method: "DELETE" });
      assert(revoked.status === 200, `revoke failed: ${revoked.status}`);
    } finally {
      await receiver?.close();
    }
  }
  const denied = await call("/chat/completions", {
    method: "POST",
    token,
    body: { messages: [{ role: "user", content: "ещё" }] }
  });
  assert(denied.status === 401, `revoked key not denied: ${denied.status}`);
  console.log("revoked key rejected: ok");
};

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
