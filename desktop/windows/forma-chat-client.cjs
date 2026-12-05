"use strict";
/** Uses the ordinary billed/idempotent chat API. Never exposes cookies to a model. */
function createFormaChatClient({ fetch: fetcher, identity, expected, live = () => true }) {
  let activeRun = null;
  const id = (value) => /^[a-zA-Z0-9_-]{1,128}$/.test(value || "");
  async function response(path, options = {}) {
    if (
      !/^\/api\/v1\/(?:chats(?:\/[a-zA-Z0-9_-]+(?:\/messages)?)?|chat-runs\/[a-zA-Z0-9_-]+\/(?:events|cancel)|model-runtime)$/.test(
        path
      )
    )
      throw Error("FORMA_ROUTE_REJECTED");
    const before = await identity();
    if (
      !before ||
      before.owner !== expected.owner ||
      before.origin !== expected.origin ||
      (!options.cancel && !live())
    )
      throw Error("FORMA_ACCESS_DENIED");
    options.signal?.throwIfAborted();
    const result = await fetcher(expected.origin + path, {
      method: options.body ? "POST" : "GET",
      redirect: "manual",
      credentials: "include",
      cache: "no-store",
      bypassCustomProtocolHandlers: true,
      headers: { "content-type": "application/json" },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: options.signal
    });
    const after = await identity();
    if (
      !after ||
      after.owner !== expected.owner ||
      after.origin !== expected.origin ||
      result.redirected ||
      (result.status >= 300 && result.status < 400) ||
      (result.url && result.url !== expected.origin + path)
    ) {
      await result.body?.cancel().catch(() => {});
      throw Error("FORMA_ACCESS_DENIED");
    }
    if (!result.ok && !(options.cancel && result.status === 409)) {
      await result.body?.cancel().catch(() => {});
      throw Error("FORMA_MODEL_HTTP_" + result.status);
    }
    return result;
  }
  async function json(path, options) {
    const res = await response(path, options);
    if (!/^application\/json(?:;|$)/i.test(res.headers.get("content-type") || ""))
      throw Error("FORMA_MODEL_RESPONSE_INVALID");
    const reader = res.body.getReader(),
      chunks = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 200000) throw Error("FORMA_MODEL_RESPONSE_TOO_LARGE");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  return {
    async supportsVision(signal) {
      const status = await json("/api/v1/model-runtime", { signal });
      if (status.mode === "mock") throw Error("FORMA_LIVE_MODEL_REQUIRED");
      return status.supports_vision === true;
    },
    async cancel(run) {
      if (id(run)) {
        const r = await response(`/api/v1/chat-runs/${run}/cancel`, {
          body: {},
          cancel: true,
          signal: AbortSignal.timeout(5000)
        });
        await r.body?.cancel().catch(() => {});
      }
    },
    async cancelActive() {
      await this.cancel(activeRun);
    },
    async turn(state, save, signal) {
      const pending = state.pending;
      if (pending.response !== undefined) return pending.response;
      // Replaying the exact persisted ID/body reconciles a lost acceptance response.
      if (!pending.run_id) {
        const accepted = await json(pending.path, { body: pending.body, signal });
        if (
          !id(accepted.chat?.id) ||
          !id(accepted.run_id) ||
          accepted.stream_url !== `/api/v1/chat-runs/${accepted.run_id}/events` ||
          (state.chat_id && state.chat_id !== accepted.chat.id)
        )
          throw Error("FORMA_MODEL_RESPONSE_INVALID");
        state.chat_id = accepted.chat.id;
        pending.run_id = accepted.run_id;
        save();
      }
      activeRun = pending.run_id;
      const cancel = () => {
        void this.cancel(pending.run_id).catch(() => {});
      };
      signal.addEventListener("abort", cancel, { once: true });
      let output = "",
        completed = false,
        buffer = "",
        size = 0;
      try {
        if (signal.aborted) {
          cancel();
          signal.throwIfAborted();
        }
        const stream = await response(`/api/v1/chat-runs/${pending.run_id}/events`, { signal });
        if (!/^text\/event-stream/i.test(stream.headers.get("content-type") || ""))
          throw Error("FORMA_MODEL_RESPONSE_INVALID");
        const reader = stream.body.getReader(),
          decoder = new TextDecoder();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 1000000) throw Error("FORMA_MODEL_RESPONSE_TOO_LARGE");
            buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, "\n");
            let end;
            while ((end = buffer.indexOf("\n\n")) >= 0) {
              const block = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              for (const line of block.split("\n"))
                if (line.startsWith("data: ")) {
                  const event = JSON.parse(line.slice(6));
                  if (event.type === "message.delta") output += event.data.delta;
                  if (event.type === "run.completed") completed = true;
                  if (["run.failed", "run.cancelled"].includes(event.type)) {
                    pending.failed = true;
                    save();
                    throw Error("FORMA_MODEL_RUN_FAILED");
                  }
                }
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        signal.throwIfAborted();
        if (!completed || !output.trim()) throw Error("FORMA_MODEL_RESPONSE_INCOMPLETE");
        pending.response = output;
        save();
        return output;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    }
  };
}
module.exports = { createFormaChatClient };
