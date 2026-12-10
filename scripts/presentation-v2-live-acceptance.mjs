import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout } from "node:timers/promises";
import process from "node:process";

const check = (condition, code) => {
  if (!condition) throw Error(code);
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const uuid = (id) => typeof id === "string" && /^[a-f0-9-]{36}$/i.test(id);
const real = (provider, model) =>
  typeof provider === "string" &&
  provider.length > 0 &&
  !/mock|fixture|fake|stub/i.test(provider) &&
  typeof model === "string" &&
  model.length > 0 &&
  !/mock|fixture|fake|stub/i.test(model);

export async function runPresentationLive(
  env = process.env,
  argv = process.argv.slice(2),
  fetchImpl = fetch
) {
  check(
    argv.includes("--confirm-live-paid-presentations") &&
      env.KOSMORA_PRESENTATION_LIVE_CONFIRM === "RUN_SIX_BOUNDED_REQUESTS",
    "LIVE_CONFIRMATION_REQUIRED"
  );
  const origin = new URL(env.COSMORA_API_ORIGIN ?? "http://127.0.0.1:3100");
  check(
    origin.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) &&
      origin.pathname === "/" &&
      !origin.username &&
      !origin.password &&
      !origin.search &&
      !origin.hash,
    "LOOPBACK_TEST_SERVER_REQUIRED"
  );
  const token = env.COSMORA_OWNER_SESSION_TOKEN;
  const directory = env.COSMORA_ACCEPTANCE_DIR;
  check(typeof token === "string" && /^\S+$/.test(token), "OWNER_SESSION_REQUIRED");
  check(typeof directory === "string" && isAbsolute(directory), "NEW_PRIVATE_REPORT_DIR_REQUIRED");
  // Exclusive creation prevents accidental repeat dispatch into the same report directory.
  mkdirSync(directory, { mode: 0o700 });
  const report = {
    schema: "kosmora.presentations.live.v1",
    max_dispatches: 6,
    dispatches: [],
    deck_id: null,
    phases: [],
    candidates: [],
    status: "preflight"
  };
  const save = () =>
    writeFileSync(join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600
    });
  save();
  const request = async (path, method = "GET", body, binary = false) => {
    check(
      path.startsWith("/api/v1/") &&
        !path.includes("\\") &&
        new URL(path, origin).origin === origin.origin,
      "INVALID_ROUTE"
    );
    const response = await fetchImpl(new URL(path, origin), {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(body
          ? { "content-type": "application/json", "x-kosmora-media-consent": "explicit" }
          : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(120_000)
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw Error("HTTP_" + response.status);
    }
    const reader = response.body?.getReader();
    check(reader, "EMPTY_RESPONSE");
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        check(size <= (binary ? 8 * 1024 * 1024 : 2_000_000), "RESPONSE_LIMIT");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks, size);
    if (binary) return { bytes, mime: response.headers.get("content-type")?.split(";")[0] };
    if (path.endsWith("/events")) return null;
    return JSON.parse(bytes.toString("utf8"));
  };
  const post = (path, body) => request(path, "POST", body);
  const put = (path, body) => request(path, "PUT", body);
  const dispatch = async (phase, path, body) => {
    check(report.dispatches.length < report.max_dispatches, "DISPATCH_CAP");
    const entry = {
      phase,
      attempt: body.critic_attempt ?? body.attempt,
      status: "outcome_unknown"
    };
    report.dispatches.push(entry);
    save();
    const result = await post(path, body);
    entry.id = result.run_id ?? result.job_id;
    check(uuid(entry.id), "INVALID_RUN_ID");
    entry.status = "accepted";
    save();
    return result;
  };
  const model = async (phase, path, input) => {
    const accepted = await dispatch(phase, path, { ...input, consent: true });
    await request("/api/v1/chat-runs/" + accepted.run_id + "/events");
    const result = await post(path + "/status", input);
    check(
      result.run_id === accepted.run_id &&
        result.status === "succeeded" &&
        real(result.provider, result.model),
      "MODEL_RESULT_NOT_VERIFIED"
    );
    report.phases.push({
      phase,
      provider: result.provider,
      model: result.model,
      run_id: result.run_id
    });
    save();
    return result;
  };
  try {
    const runtime = await request("/api/v1/model-runtime");
    check(
      runtime.mode !== "mock" &&
        real(runtime.provider, runtime.model) &&
        runtime.credential_configured === true &&
        runtime.fallback_to_mock === false &&
        runtime.max_attempts_per_route === 1 &&
        Number.isInteger(runtime.max_output_tokens) &&
        runtime.max_output_tokens <= 4000,
      "REAL_BOUNDED_RUNTIME_REQUIRED"
    );
    const operations = await request("/api/v1/operations/status");
    check(operations.process_stop === null, "EMERGENCY_STOP_ACTIVE");
    const capabilities = await request("/api/v1/media/capabilities");
    check(
      capabilities.capabilities?.image_generation?.ready === true,
      "IMAGE_GENERATION_UNAVAILABLE"
    );
    const privacy = await request("/api/v1/personal-settings/privacy");
    check(privacy.ready && privacy.lifecycle === "active", "OWNER_NOT_READY");
    const source = "Солнце — звезда в центре Солнечной системы. Земля обращается вокруг Солнца.";
    const deck = await post("/api/v1/presentations/import", {
      format: "kosmora-presentation-v1",
      title: "Солнечная система — live acceptance",
      theme: "paper",
      slides: [
        { id: "sun", layout: "title", title: "Солнце", body: "", aside: "", notes: "" },
        { id: "earth", layout: "content", title: "Земля", body: "", aside: "", notes: "" }
      ]
    });
    check(uuid(deck.id) && Number.isInteger(deck.version), "INVALID_DECK");
    report.deck_id = deck.id;
    save();
    const root = "/api/v1/presentations/" + deck.id;
    const sourceState = await put(root + "/source", {
      version: 0,
      deck_version: deck.version,
      source_mode: "provided",
      source_text: source,
      preserve_text: true
    });
    const versions = (state) => ({ version: state.version, deck_version: deck.version });
    const brief =
      "Тёмно-синяя научно-популярная стилистика, крупный читаемый русский текст, без лишних надписей.";
    const design = await model("art_director", root + "/design/proposal", {
      ...versions(sourceState),
      attempt: randomUUID(),
      brief
    });
    check(design.passport && !design.source_truncated, "DESIGN_UNAVAILABLE");
    writeFileSync(join(directory, "design.json"), JSON.stringify(design.passport, null, 2), {
      mode: 0o600
    });
    const designState = await put(root + "/design", {
      ...versions(sourceState),
      passport: design.passport,
      design: brief,
      aspect_ratio: "16:9",
      quality: "draft",
      numbering: false
    });
    const plan = await model("slide_planner", root + "/plan/proposal", {
      ...versions(designState),
      attempt: randomUUID()
    });
    check(
      Array.isArray(plan.plan) &&
        plan.plan.length === 2 &&
        plan.plan.map((slide) => slide.body).join("") === source,
      "SOURCE_FIDELITY_FAILED"
    );
    writeFileSync(join(directory, "plan.json"), JSON.stringify(plan.plan, null, 2), {
      mode: 0o600
    });
    const planState = await put(root + "/plan", { ...versions(designState), plan: plan.plan });
    report.status = "generating";
    save();
    for (const slide of plan.plan) {
      check(["sun", "earth"].includes(slide.slide_id), "INVALID_SLIDE_ID");
      const path = root + "/renders/" + slide.slide_id;
      const attempt = randomUUID();
      const generated = await dispatch("image_" + slide.slide_id, path + "/generate", {
        ...versions(planState),
        attempt,
        consent: true,
        native_ratio_acknowledged: true,
        design_excerpt_acknowledged: true
      });
      let job;
      for (let i = 0; i < 80; i++) {
        job = await request("/api/v1/media/jobs/" + generated.job_id);
        check(job.id === generated.job_id && job.kind === "image", "JOB_IDENTITY_MISMATCH");
        if (["done", "failed", "cancelled"].includes(job.status)) break;
        await setTimeout(1500);
      }
      check(job?.status === "done" && real(job.provider, job.model), "IMAGE_RESULT_NOT_VERIFIED");
      const image = await request("/api/v1/media/assets/" + job.id, "GET", undefined, true);
      check(
        ["image/jpeg", "image/png"].includes(image.mime) &&
          image.mime === job.asset?.mime &&
          image.bytes.length === job.asset.bytes &&
          hash(image.bytes) === job.asset.sha256,
        "IMAGE_HASH_MISMATCH"
      );
      const filename = slide.slide_id + (image.mime === "image/png" ? ".png" : ".jpg");
      writeFileSync(join(directory, filename), image.bytes, { mode: 0o600 });
      const entry = {
        slide_id: slide.slide_id,
        job_id: job.id,
        attempt,
        filename,
        sha256: job.asset.sha256,
        provider: job.provider,
        model: job.model,
        critic: null
      };
      report.candidates.push(entry);
      save();
      const criticAttempt = randomUUID();
      const critic = await model("critic_" + slide.slide_id, path + "/critic", {
        ...versions(planState),
        attempt,
        job_id: job.id,
        critic_attempt: criticAttempt
      });
      entry.critic = { ...critic.report, critic_attempt: criticAttempt, run_id: critic.run_id };
      save();
    }
    // Never claim human review or export an unreviewed result. The actual owner
    // opens the project, inspects candidates, accepts them and downloads PPTX.
    report.status = "awaiting_human_review";
    report.version = planState.version;
    report.deck_version = deck.version;
    save();
    return { ok: true, directory };
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    report.error = /^[A-Z0-9_]{1,100}$/.test(code) ? code : "UNEXPECTED_FAILURE";
    report.status = "stopped_no_retry";
    save();
    return { ok: false, directory };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await runPresentationLive();
    process.stdout.write(
      "Presentations live " +
        (result.ok ? "awaiting human review" : "stopped") +
        ". Private report directory: " +
        result.directory +
        "\n"
    );
    if (!result.ok) process.exitCode = 1;
  } catch {
    process.stderr.write(
      "Live acceptance not started: check explicit consent, loopback test server, owner session and new private report directory.\n"
    );
    process.exitCode = 2;
  }
}
