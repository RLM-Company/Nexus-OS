import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { acceptanceConfiguration, acceptanceStreamData } from "./live-ai-work-acceptance.mjs";

const OPT_IN = "RUN_ONE_BOUNDED_CHAT_CANCELLATION";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const check = (condition, code) => {
  if (!condition) throw new Error(code);
};

export async function runChatCancellation(env, fetchImpl = globalThis.fetch) {
  check(env.COSMORA_CHAT_CANCEL_ACCEPTANCE === OPT_IN, "CANCEL_OPT_IN_REQUIRED");
  check(/^[a-f0-9]{40}$/.test(env.COSMORA_CANDIDATE_SHA ?? ""), "CANDIDATE_SHA_REQUIRED");
  const approvalRef = env.COSMORA_APPROVAL_REF ?? "";
  check(/^[A-Za-z0-9_-]{1,80}$/.test(approvalRef), "APPROVAL_REFERENCE_REQUIRED");
  const config = acceptanceConfiguration({
    ...env,
    COSMORA_LIVE_ACCEPTANCE: "RUN_FIVE_BOUNDED_MODEL_REQUESTS"
  });
  fs.mkdirSync(config.directory, { mode: 0o700 });
  const report = {
    format: "kosmora.i02-chat-cancellation.v1",
    candidate_sha_operator_asserted: env.COSMORA_CANDIDATE_SHA,
    approval_ref: env.COSMORA_APPROVAL_REF,
    max_model_requests: 1,
    started_at: new Date().toISOString(),
    ok: false,
    dispatch_attempted: false,
    first_delta: false,
    cancel_attempted: false
  };
  const save = () =>
    fs.writeFileSync(path.join(config.directory, "report.json"), JSON.stringify(report, null, 2), {
      mode: 0o600
    });
  save();
  const request = async (route, body, method = "GET", signal = AbortSignal.timeout(30_000)) => {
    const url = new URL(route, config.origin);
    check(url.origin === config.origin && url.pathname.startsWith("/api/v1/"), "INVALID_API_PATH");
    const response = await fetchImpl(url, {
      method,
      headers: {
        Authorization: "Bearer " + config.token,
        ...(body === undefined ? {} : { "content-type": "application/json" })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal
    });
    check(response.ok, "HTTP_" + response.status);
    return response;
  };
  const json = async (...args) => (await request(...args)).json();
  let reader;
  const cancel = async () => {
    report.cancel_attempted = true;
    save();
    const result = await json("/api/v1/chat-runs/" + report.run_id + "/cancel", undefined, "POST");
    check(
      result.run_id === report.run_id && result.status === "cancelled",
      "CANCEL_NOT_ACKNOWLEDGED"
    );
    report.cancel_acknowledged = true;
    save();
  };
  try {
    const runtime = await json("/api/v1/model-runtime");
    check(
      runtime.mode !== "mock" &&
        typeof runtime.mode === "string" &&
        typeof runtime.provider === "string" &&
        runtime.provider !== "mock" &&
        typeof runtime.model === "string" &&
        typeof runtime.registry_version === "string" &&
        runtime.credential_configured === true &&
        runtime.fallback_to_mock === false,
      "REAL_MODEL_REQUIRED"
    );
    check(runtime.max_attempts_per_route === 1, "SINGLE_ATTEMPT_REQUIRED");
    check(
      Number.isInteger(runtime.max_output_tokens) &&
        runtime.max_output_tokens > 0 &&
        runtime.max_output_tokens <= 2000,
      "CHAT_OUTPUT_CAP_REQUIRED"
    );
    const operations = await json("/api/v1/operations/status");
    check(operations.process_stop === null, "EMERGENCY_STOP_ACTIVE");
    const privacy = await json("/api/v1/personal-settings/privacy");
    check(privacy.ready && privacy.lifecycle === "active", "OWNER_NOT_READY");
    report.registry_version = runtime.registry_version;
    report.output_cap = runtime.max_output_tokens;
    report.client_message_id = randomUUID();
    report.dispatch_attempted = true;
    save();
    const accepted = await json(
      "/api/v1/chats",
      {
        initial_message:
          "Synthetic cancellation test. Write a numbered list of 200 imaginary colors, no tools.",
        client_message_id: report.client_message_id
      },
      "POST"
    );
    check(uuid.test(accepted.run_id) && uuid.test(accepted.chat?.id), "INVALID_ACCEPTED_IDS");
    report.run_id = accepted.run_id;
    report.chat_id = accepted.chat.id;
    save();
    const streamPath = "/api/v1/chat-runs/" + report.run_id + "/events";
    check(accepted.stream_url === streamPath, "UNEXPECTED_STREAM_PATH");
    const response = await request(streamPath, undefined, "GET", AbortSignal.timeout(60_000));
    check(response.headers.get("content-type")?.includes("text/event-stream"), "SSE_REQUIRED");
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    let bytes = 0;
    let cancelled = false;
    while (!cancelled) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      check(bytes <= 512_000, "STREAM_SIZE_LIMIT");
      pending += decoder.decode(part.value, { stream: true });
      let boundary;
      while ((boundary = /\r?\n\r?\n/.exec(pending))) {
        const frame = pending.slice(0, boundary.index).split(/\r?\n/);
        pending = pending.slice(boundary.index + boundary[0].length);
        const type = frame
          .find((line) => line.startsWith("event:"))
          ?.slice(6)
          .trim();
        const data = frame
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        const event = acceptanceStreamData(type, data, report.run_id);
        check(type !== "run.completed" && type !== "run.failed", "RUN_ENDED_BEFORE_CANCELLATION");
        if (type === "message.delta" && typeof event.delta === "string" && event.delta.length) {
          if (!report.first_delta) {
            report.first_delta = true;
            await cancel();
          }
        }
        if (type === "run.cancelled") {
          cancelled = true;
          break;
        }
      }
    }
    check(report.first_delta && report.cancel_acknowledged && cancelled, "CANCEL_EVIDENCE_MISSING");
    const detail = await json("/api/v1/chats/" + report.chat_id);
    const messages = detail.messages.filter(
      (message) => message.role === "assistant" && message.run_id === report.run_id
    );
    check(messages.length === 1 && messages[0].status === "cancelled", "CANCEL_NOT_PERSISTED");
    report.ok = true;
  } catch (error) {
    report.error =
      error instanceof Error && /^[A-Z0-9_]+$/.test(error.message)
        ? error.message
        : "CANCEL_ACCEPTANCE_FAILED";
  } finally {
    if (report.run_id && !report.cancel_attempted && !report.ok) {
      try {
        await cancel();
      } catch {
        report.cleanup_error = "CANCELLATION_UNVERIFIED";
      }
    }
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    report.finished_at = new Date().toISOString();
    save();
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const report = await runChatCancellation(process.env);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    process.exitCode = report.ok ? 0 : 1;
  } catch {
    process.stderr.write("CHAT_CANCELLATION_NOT_STARTED\n");
    process.exitCode = 1;
  }
}
