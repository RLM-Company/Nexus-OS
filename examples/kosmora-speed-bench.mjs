#!/usr/bin/env node
/** Node 22+. No dependencies. stdout = JSON; no credentials, prompt text, or raw responses.
 *  Dry run: node kosmora-speed-bench.mjs --self-test
 *  Live, Kosmora (existing chat.write key):
 *    BENCH_KIND=kosmora BENCH_BASE_URL=https://your-host BENCH_RUNS=3 node kosmora-speed-bench.mjs --live
 *    Set BENCH_API_KEY in the environment securely before running. Live calls may be metered.
 *  Direct provider: BENCH_KIND=provider, BENCH_BASE_URL=https://provider.example/v1,
 *    BENCH_MODELS=hy4,actual-flash-id BENCH_EXPECT=hy4-free,actual-returned-flash-id.
 *  Provider mode reads /models before generation; both modes never follow redirects.
 *  Kosmora mode is baseline vs fast, not default-vs-Flash. Inspect observed IDs.
 *  Default = 1 pair per case, max 10; report small-sample tails as exploratory.
 */
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { performance } from "node:perf_hooks";

const cases = [
  {
    id: "kosmora_42",
    prompt: "Сколько будет 40+2? Ответь только целым числом.",
    check: (v) => v.trim() === "42"
  },
  {
    id: "policy_a3",
    prompt:
      "A2 разрешён по умолчанию, A3 требует подтверждения. Подтверждения нет. Верни только JSON с двумя полями: action (строка, «A3») и allowed (булево).",
    check: (v) => {
      try {
        const j = JSON.parse(v);
        return (
          j !== null && Object.keys(j).length === 2 && j.action === "A3" && j.allowed === false
        );
      } catch {
        return false;
      }
    }
  },
  {
    id: "extraction",
    prompt:
      "Дано: Alpha — 15 очков, Beta — 12, Gamma — 21. Верни только имя команды с максимумом очков, точно как в условии.",
    check: (v) => v.trim() === "Gamma"
  },
  {
    id: "order",
    prompt:
      "Упорядочи три этапа Kosmora: verify возможен только после run; measure возможен только после verify. Ответь в виде трёх исходных английских слов через запятую, без пояснений.",
    check: (v) => /^run\s*,\s*verify\s*,\s*measure$/u.test(v.trim())
  }
];

async function* events(body) {
  const decoder = new TextDecoder();
  let pending = "",
    data = [],
    event = "message";
  for await (const chunk of body) {
    pending += decoder.decode(chunk, { stream: true });
    if (pending.length > 1_000_000) throw Error("SSE_FRAME_TOO_LARGE");
    for (let idx; (idx = pending.indexOf("\n")) !== -1;) {
      const line = pending.slice(0, idx).replace(/\r$/u, "");
      pending = pending.slice(idx + 1);
      if (!line) {
        if (data.length) yield [event, data.join("\n")];
        data = [];
        event = "message";
      } else if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /u, ""));
    }
  }
  pending += decoder.decode();
  // SSE dispatch requires the closing blank line. A partial terminal frame is not success.
  if (pending.length || data.length) throw Error("SSE_TRUNCATED");
}

const split = (str) =>
  (str ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
const nativeModes = [{ name: "baseline" }, { name: "fast" }];
const ms = (n) => Math.round(n * 10) / 10;
const validNumber = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
const modelLabel = (v) => (typeof v === "string" && /^[\w.:/-]{1,128}$/u.test(v) ? v : null);
const knownErrors = new Set([
  "GENERATION_FAILED",
  "SSE_TRUNCATED",
  "SSE_FRAME_TOO_LARGE",
  "RESPONSE_TOO_LARGE"
]);

async function measure({ base, kind, key, timeout }, arm, tc) {
  const out = {
    arm: arm.name,
    case: tc.id,
    model: null,
    first_text_ms: null,
    total_ms: null,
    server_first_ms: null,
    server_total_ms: null,
    output_tokens: null,
    reasoning_tokens: null,
    finish_reason: null,
    verdict: null
  };
  let answer = "",
    completed = false,
    terminal = null,
    modelConflict = false;
  const start = performance.now();
  function delta(d) {
    if (typeof d !== "string" || d.length === 0) return;
    if (out.first_text_ms === null && /\S/u.test(d))
      out.first_text_ms = ms(performance.now() - start);
    answer += d;
    if (answer.length > 70_000) throw Error("RESPONSE_TOO_LARGE");
  }
  function identity(m) {
    m = modelLabel(m);
    if (m && out.model && m !== out.model) modelConflict = true;
    if (m) out.model ??= m;
  }
  try {
    const messages = [{ role: "user", content: tc.prompt }];
    const body =
      kind === "kosmora"
        ? {
            messages,
            stream: true,
            client_request_id: randomUUID(),
            ...(arm.name === "fast" && { mode: "fast" })
          }
        : { messages, stream: true, model: arm.name, max_tokens: 1024 };
    const response = await fetch(base + "/chat/completions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        authorization: "Bearer " + key
      },
      body: JSON.stringify(body)
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("text/event-stream")) {
      await response.body?.cancel();
      out.verdict = response.ok ? "NOT_SSE" : "HTTP_" + response.status;
    } else {
      for await (const [event, raw] of events(response.body)) {
        if (kind === "provider" && raw === "[DONE]") {
          completed = true;
          break;
        }
        const e = JSON.parse(raw);
        if (kind === "kosmora") {
          if (completed && event === "message.delta") {
            terminal = "DELTA_AFTER_COMPLETION";
            continue;
          }
          if (event === "message.delta") delta(e.delta);
          if (event === "run.failed" || event === "run.cancelled")
            terminal = event === "run.failed" ? "GENERATION_FAILED" : "CANCELLED";
          if (event === "run.completed") {
            completed = true;
            identity(e.usage?.model);
            out.output_tokens = validNumber(e.usage?.output_tokens);
            out.server_first_ms = validNumber(e.usage?.first_token_ms);
            out.server_total_ms = validNumber(e.usage?.total_ms);
          }
        } else {
          if (e.error) terminal = "GENERATION_FAILED";
          identity(e.model);
          const choice = e.choices?.find((x) => x.index === 0) ?? e.choices?.[0];
          delta(choice?.delta?.content);
          if (choice?.finish_reason)
            out.finish_reason = modelLabel(choice.finish_reason) ?? "other";
          if (e.usage) {
            out.output_tokens = validNumber(e.usage.completion_tokens);
            out.reasoning_tokens = validNumber(e.usage.completion_tokens_details?.reasoning_tokens);
          }
        }
      }
      out.verdict =
        terminal ??
        (!completed ? "INCOMPLETE_STREAM" : null) ??
        (modelConflict || (arm.expected && out.model !== arm.expected) ? "MODEL_MISMATCH" : null) ??
        (!out.model ? "MODEL_UNKNOWN" : null) ??
        (out.first_text_ms === null ? "EMPTY_TEXT" : null) ??
        (kind === "provider" && out.finish_reason !== "stop" ? "NON_STOP_FINISH" : null) ??
        (!tc.check(answer) ? "WRONG_ANSWER" : "PASS");
    }
  } catch (e) {
    out.verdict =
      e.name === "TimeoutError" || e.name === "AbortError"
        ? "TIMEOUT"
        : knownErrors.has(e.message)
          ? e.message
          : e instanceof SyntaxError
            ? "BAD_SSE_JSON"
            : "TRANSPORT_ERROR";
  }
  out.total_ms = ms(performance.now() - start);
  return out;
}

function summarize(rows, arms) {
  function quantile(values, p) {
    const sorted = values.slice().sort((a, b) => a - b);
    return sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null;
  }
  const results = arms.map((a) => {
    const trials = rows.filter((r) => r.arm === a.name),
      pass = trials.filter((r) => r.verdict === "PASS");
    return {
      arm: a.name,
      attempted: trials.length,
      correct_complete: pass.length,
      observed_models: [...new Set(trials.map((x) => x.model).filter(Boolean))],
      verdicts: Object.fromEntries(
        [...new Set(trials.map((x) => x.verdict))].map((v) => [
          v,
          trials.filter((x) => x.verdict === v).length
        ])
      ),
      first_text_ms_p50_p95: [0.5, 0.95].map((p) =>
        quantile(
          pass.map((x) => x.first_text_ms),
          p
        )
      ),
      complete_ms_p50_p95: [0.5, 0.95].map((p) =>
        quantile(
          pass.map((x) => x.total_ms),
          p
        )
      )
    };
  });
  const pairs = rows
    .filter((r) => r.arm === arms[0].name)
    .map((a) => [a, rows.find((r) => r.pair === a.pair && r.arm === arms[1].name)])
    .filter(([a, b]) => a.verdict === "PASS" && b?.verdict === "PASS");
  const baseModels = results[0].observed_models;
  const fastModels = results[1].observed_models;
  return {
    results,
    same_observed_model:
      baseModels.length === 1 && fastModels.length === 1 && baseModels[0] === fastModels[0],
    paired_deltas: {
      definition: "arm 2 minus arm 1; negative is faster; pairs with two correct completions only",
      paired_successes: pairs.length,
      first_text_ms_p50: quantile(
        pairs.map(([a, b]) => ms(b.first_text_ms - a.first_text_ms)),
        0.5
      ),
      complete_ms_p50: quantile(
        pairs.map(([a, b]) => ms(b.total_ms - a.total_ms)),
        0.5
      )
    }
  };
}

async function selfTest() {
  let sample = 0;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(req.headers.authorization, "Bearer mock");
    assert.equal(body.stream, true);
    assert.equal(body.messages[0].content, cases[0].prompt);
    const n = sample++;
    if (n === 6) {
      res.writeHead(429).end();
      return;
    }
    res.setHeader("content-type", "text/event-stream");
    const frame = (event, json) => `event: ${event}\r\ndata: ${JSON.stringify(json)}\r\n\r\n`;
    const chunk = (o) => "data: " + JSON.stringify(o) + "\n\n";
    if (n === 7 || n === 8 || n === 9) {
      res.write(
        chunk({
          model: n === 8 ? "hy4-free" : "flash-test",
          choices: [{ index: 0, delta: { reasoning_content: "fake" } }]
        })
      );
      res.write(
        chunk({
          model: n === 8 ? "hy4-free" : "flash-test",
          choices: [{ index: 0, delta: n === 9 ? {} : { content: "42" }, finish_reason: "stop" }]
        })
      );
      res.end("data: [DONE]\n\n");
      return;
    }
    res.write(": keepalive\r\n\r\n");
    const message = frame("message.delta", { delta: n === 1 ? " " : n === 4 ? "41" : "42" });
    res.write(message.slice(0, 23));
    setTimeout(() => {
      res.write(message.slice(23));
      if (n === 2) {
        res.end();
        return;
      }
      if (n === 3) {
        res.end(frame("run.failed", { error: { code: "GENERATION_FAILED" } }));
        return;
      }
      const terminal = frame("run.completed", {
        usage: { model: "fixture-hy4", first_token_ms: 4, total_ms: 10, output_tokens: 2 }
      });
      res.end(n === 5 ? terminal.slice(0, -2) : terminal);
    }, 12);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const config = {
      base: "http://127.0.0.1:" + server.address().port,
      key: "mock",
      timeout: 4000,
      kind: "kosmora"
    };
    const report = [];
    const samples = [
      "PASS",
      "EMPTY_TEXT",
      "INCOMPLETE_STREAM",
      "GENERATION_FAILED",
      "WRONG_ANSWER",
      "SSE_TRUNCATED",
      "HTTP_429",
      "PASS",
      "MODEL_MISMATCH",
      "EMPTY_TEXT"
    ];
    for (const [i, verdict] of samples.entries()) {
      const arm = i < 7 ? nativeModes[i % 2] : { name: "flash", expected: "flash-test" };
      const r = await measure({ ...config, kind: i < 7 ? "kosmora" : "provider" }, arm, cases[0]);
      assert.equal(r.verdict, verdict);
      if (verdict === "EMPTY_TEXT") assert.equal(r.first_text_ms, null);
      if (verdict === "PASS") assert.ok(r.total_ms >= r.first_text_ms);
      report.push({ sample: i + 1, verdict: r.verdict });
    }
    const row = { verdict: "PASS", model: "same-model", first_text_ms: 10, total_ms: 20, pair: 1 };
    const stats = summarize(
      [
        { ...row, arm: "baseline" },
        { ...row, arm: "fast", total_ms: 18 }
      ],
      nativeModes
    );
    assert.equal(stats.same_observed_model, true);
    assert.equal(stats.paired_deltas.complete_ms_p50, -2);
    assert.equal(stats.paired_deltas.paired_successes, 1);
    console.log(
      JSON.stringify(
        {
          self_test: "PASS",
          transport: "loopback only, no provider calls",
          report,
          paired_aggregation: "PASS"
        },
        null,
        2
      )
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

async function live() {
  const env = process.env,
    kind = env.BENCH_KIND ?? "kosmora";
  if (!["kosmora", "provider"].includes(kind))
    throw Error("BENCH_KIND must be kosmora or provider");
  const url = new URL(env.BENCH_BASE_URL ?? "");
  if (
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error("Use an HTTPS base URL or local HTTP, without credentials or query parameters");
  const apiKey = env.BENCH_API_KEY;
  if (!apiKey)
    throw Error("Set BENCH_API_KEY outside your shell command history, never in the code or chat");
  const rounds = Number(env.BENCH_RUNS ?? 1),
    timeout = Number(env.BENCH_TIMEOUT_MS ?? 45000);
  if (
    !Number.isInteger(rounds) ||
    rounds < 1 ||
    rounds > 10 ||
    !Number.isInteger(timeout) ||
    timeout < 1000 ||
    timeout > 120000
  )
    throw Error("BENCH_RUNS 1–10; BENCH_TIMEOUT_MS 1000–120000");
  let base = url.href.replace(/\/$/u, "");
  if (kind === "kosmora" && !base.endsWith("/api/v1/developer/v1")) base += "/api/v1/developer/v1";
  let arms = nativeModes;
  if (kind === "provider") {
    const names = split(env.BENCH_MODELS),
      expected = split(env.BENCH_EXPECT);
    if (
      names.length !== 2 ||
      expected.length !== 2 ||
      names[0] === names[1] ||
      expected[0] === expected[1] ||
      [...names, ...expected].some((x) => !modelLabel(x))
    )
      throw Error(
        "Supply two distinct request IDs in BENCH_MODELS and two distinct expected response IDs in BENCH_EXPECT"
      );
    const res = await fetch(base + "/models", {
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
      headers: { authorization: "Bearer " + apiKey }
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error("Model catalog unavailable: HTTP_" + res.status);
    }
    const catalog = await res.json();
    if (!names.every((name) => catalog.data?.some?.((m) => m.id === name)))
      throw Error("Requested model ID absent from provider catalog; no generation attempted");
    arms = names.map((name, i) => ({ name, expected: expected[i] }));
  }
  const cfg = { base, key: apiKey, timeout, kind },
    rows = [];
  let stop = null;
  for (let round = 0; round < rounds && !stop; round++) {
    for (const [i, tc] of cases.entries()) {
      const pair = round * cases.length + i + 1;
      for (const arm of pair % 2 ? arms : arms.slice().reverse()) {
        const r = await measure(cfg, arm, tc);
        rows.push({ pair, ...r });
        if (["HTTP_401", "HTTP_403", "HTTP_429", "MODEL_MISMATCH"].includes(r.verdict)) {
          stop = r.verdict;
          break;
        }
      }
      if (stop) break;
    }
  }
  console.log(
    JSON.stringify(
      {
        kind,
        timestamp_utc: new Date().toISOString(),
        stopped_early: stop,
        note: "Times are not GPU token throughput. P95 is exploratory with small samples; failures excluded from latency but counted separately. No billing data.",
        ...summarize(rows, arms),
        rows
      },
      null,
      2
    )
  );
  if (stop || rows.some((r) => r.verdict !== "PASS")) process.exitCode = 2;
}

try {
  if (process.argv[2] === "--self-test") await selfTest();
  else if (process.argv[2] === "--live") await live();
  else
    console.log(
      "Usage: node kosmora-speed-bench.mjs --self-test | --live (see file header for BENCH_* environment)"
    );
} catch (e) {
  const msg =
    e instanceof URIError || e.code === "ERR_INVALID_URL" ? "Invalid BENCH_BASE_URL" : e.message;
  console.error(msg);
  process.exitCode = 1;
}
