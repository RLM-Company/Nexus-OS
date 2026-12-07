#!/usr/bin/env node
"use strict";
/**
 * HTTP executor for Koscode `check: "forma"` jobs.
 *
 * Wire-compatible with the existing createCodeAgentHttpExecutor contract
 * (PUT /v1/jobs/:id, GET /v1/jobs/:id, DELETE /v1/jobs/:id). OC2 can point the
 * operator-configured CODE_AGENT_EXECUTOR_URL at this listener without editing
 * the Koscode runner: this is a separate local process, never repository code.
 *
 * Every successful result is backed by a real locally installed Forma 0.4.5
 * WASM build and independently inspected geometry. If the runtime is missing
 * or the snapshot digest does not match, the job is "unavailable"/"failed" —
 * never a fake pass. One build job at a time, bounded output and cancellation.
 *
 * Usage:
 *   KOSMORA_FORMA_RUNTIME_ROOT=<forma-3d> \
 *   FORMA_EXECUTOR_TOKEN=<32+ char token> \
 *   node scripts/forma-executor-server.cjs [port]
 */
const { createServer } = require("node:http");
const { timingSafeEqual, randomUUID } = require("node:crypto");
const { createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { join } = require("node:path");

const token = process.env.FORMA_EXECUTOR_TOKEN || "";
if (!/^[A-Za-z0-9_-]{32,256}$/.test(token)) {
  process.stderr.write("FORMA_EXECUTOR_TOKEN_REQUIRED\n");
  process.exitCode = 2;
} else {
  const port = Number(process.argv[2] || 0);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write("FORMA_EXECUTOR_INVALID_PORT\n");
    process.exitCode = 2;
  } else {
    start(port);
  }
}

function start(port) {
  const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
  const checker = join(__dirname, "check-forma-repository.cjs");
  const jobs = new Map();
  let closing = false;
  const digest = (files) => {
    const hash = createHash("sha256").update("kosmora-code-agent-snapshot-v1\0");
    for (const file of files) {
      const p = Buffer.from(file.path, "utf8");
      const c = Buffer.from(file.content, "utf8");
      hash.update(`${p.length}:`).update(p).update(`${c.length}:`).update(c);
    }
    return hash.digest("hex");
  };
  const server = createServer((request, response) => {
    const send = (code, body) => {
      response.writeHead(code, {
        "content-type": "application/json",
        "cache-control": "no-store"
      });
      response.end(JSON.stringify(body));
    };
    const auth = Buffer.from(request.headers.authorization || "");
    const expected = Buffer.from(`Bearer ${token}`);
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      send(401, { error: "UNAUTHORIZED" });
      request.resume();
      return;
    }
    const match = /^\/v1\/jobs\/([a-f0-9-]+)$/i.exec(request.url || "");
    const id = match?.[1];
    if (!id || !UUID.test(id)) {
      send(404, { error: "NOT_FOUND" });
      request.resume();
      return;
    }
    void (async () => {
      if (request.method === "PUT") {
        if (closing) return send(503, { error: "UNAVAILABLE" });
        let body = "";
        for await (const chunk of request) {
          body += chunk.toString("utf8");
          if (body.length > 3_200_000) throw Error("BODY_LIMIT");
        }
        const input = JSON.parse(body);
        if (
          !input ||
          Object.keys(input).sort().join(",") !== "check,expectedDigest,files" ||
          input.check !== "forma" ||
          typeof input.expectedDigest !== "string" ||
          !Array.isArray(input.files) ||
          input.files.some((f) => !f || Object.keys(f).sort().join(",") !== "content,path")
        )
          throw Error("INVALID_JOB");
        const actual = digest(input.files);
        if (actual !== input.expectedDigest) throw Error("SNAPSHOT_CHANGED");
        const old = jobs.get(id);
        if (old) {
          const same = old.digest === actual && old.check === input.check;
          return send(same ? 200 : 409, { accepted: same });
        }
        for (const [key, job] of jobs)
          if (job.result && Date.now() - job.at > 600_000) jobs.delete(key);
        if (jobs.size >= 16 || [...jobs.values()].filter((j) => !j.result).length >= 1)
          return send(429, { error: "BUSY" });
        const controller = new AbortController();
        const job = {
          digest: actual,
          check: input.check,
          controller,
          result: undefined,
          at: Date.now()
        };
        jobs.set(id, job);
        const child = spawn(process.execPath, [checker], {
          stdio: ["pipe", "pipe", "pipe"],
          env: { ...process.env, NODE_OPTIONS: "" }
        });
        let stderr = "";
        let stdout = "";
        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString("utf8").slice(0, 8000);
        });
        child.stdout.on("data", (chunk) => {
          stdout += chunk.toString("utf8").slice(0, 20000);
        });
        controller.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
        child.once("close", (code) => {
          const receipts = stdout
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => {
              try {
                return JSON.parse(line);
              } catch {
                return null;
              }
            });
          const valid =
            code === 0 &&
            receipts.length > 0 &&
            receipts.every(
              (r) =>
                r &&
                r.format === "kosmora.forma.check-receipt.v1" &&
                r.result === "pass" &&
                r.source?.sha256 &&
                r.tool?.version === "0.4.5"
            );
          job.result = {
            status: controller.signal.aborted
              ? "cancelled"
              : valid
                ? "passed"
                : code === 125 || code === 126 || code === 127
                  ? "unavailable"
                  : "failed",
            snapshotDigest: actual,
            exitCode: code,
            stdout: stdout.slice(0, 16000),
            stderr: stderr.slice(0, 4000),
            truncated: stdout.length > 20000 || stderr.length > 8000,
            journal: [
              {
                at: new Date().toISOString(),
                event: valid ? "finished" : "unavailable",
                detail: `forma:${input.check}:local-wasm`
              }
            ],
            cleanupVerified: child.killed || code !== null
          };
          job.at = Date.now();
        });
        child.stdin.end(JSON.stringify({ files: input.files, commit_binding: actual }));
        send(202, { accepted: true });
        return;
      }
      const job = jobs.get(id);
      if (!job) return send(404, { error: "NOT_FOUND" });
      if (request.method === "DELETE") {
        job.controller.abort();
        send(200, job.result || { status: "cancelled", snapshotDigest: job.digest });
        return;
      }
      if (request.method === "GET") {
        send(job.result ? 200 : 202, job.result || { running: true });
        return;
      }
      send(405, { error: "METHOD_NOT_ALLOWED" });
    })().catch((error) => {
      process.stderr.write(
        "EXECUTOR_ERROR: " + (error && error.message ? error.message : String(error)) + "\n"
      );
      send(400, { error: "BAD_REQUEST" });
    });
  });
  server.listen(port, "127.0.0.1", () => {
    process.stdout.write(
      JSON.stringify({
        status: "listening",
        port: server.address().port,
        check: "forma",
        tool: "forma-3d@0.4.5"
      }) + "\n"
    );
  });
  const stop = () => {
    closing = true;
    for (const job of jobs.values()) job.controller.abort();
    server.close();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
