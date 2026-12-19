import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import process from "node:process";
import { childEnvironment } from "./presentation-demo.mjs";

/**
 * Isolated rehearsal of the release on the local host. No network provider, no
 * real database: MODEL_PROVIDER=mock and a temporary SQLite file. The web build
 * is reused from the host checkout when present; in CI the workflow builds it
 * from the release source first.
 *
 * Modes:
 *   node scripts/rehearse-release.mjs                      # full happy path
 *   node scripts/rehearse-release.mjs --fail-at <stage>    # rollback drill
 *   node scripts/rehearse-release.mjs --rollback-root <previous-build> # two-version rollback
 *   node scripts/rehearse-release.mjs --low-disk           # low-disk drill
 *
 * Stages (in order): prepare, migrate, api-start, api-health, web-start,
 * web-health, restart, verify-version, rollback.
 */
const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const expectedSha = option("--expected-sha");
let sourceSha;
if (args.includes("--expected-sha")) {
  if (!/^[0-9a-f]{40}$/u.test(expectedSha ?? "")) throw new Error("Invalid expected SHA.");
  sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  if (sourceSha !== expectedSha) throw new Error("Rehearsal checkout does not match expected SHA.");
  const dirty = execFileSync("git", ["diff", "--name-only", "HEAD", "--"], {
    cwd: root,
    encoding: "utf8"
  });
  if (dirty.trim()) throw new Error("Rehearsal checkout has tracked changes.");
}
const previousRoot = option("--rollback-root");
if (args.includes("--rollback-root")) {
  if (!previousRoot || previousRoot.startsWith("--"))
    throw Error("--rollback-root requires the separately built previous worktree");
  const { rehearseVersionRollback } = await import("./rehearse-version-rollback.mjs");
  await rehearseVersionRollback({
    previousRoot,
    reportDir: option("--report-dir"),
    requestedPort: Number(option("--api-port") ?? 0)
  });
  process.exit();
}
let failAt = option("--fail-at");
const lowDisk = args.includes("--low-disk");
const reportDirOverride = option("--report-dir");
const stages = [
  "prepare",
  "migrate",
  "api-start",
  "api-health",
  "web-start",
  "web-health",
  "restart",
  "verify-version",
  "rollback"
];
if (failAt !== undefined && !stages.includes(failAt)) {
  throw new Error(`Unknown stage. Choose one of: ${stages.join(", ")}`);
}

const sandbox = join(tmpdir(), `kosmora-rehearsal-${process.pid}`);
const db = join(sandbox, "data", "rehearsal.sqlite");
const ports = {
  // The web Next build bakes COSMORA_API_ORIGIN into its rewrites at build
  // time; the default build uses 3100, so the rehearsal API must use it too.
  api: Number(option("--api-port") ?? 3100),
  web: Number(option("--web-port") ?? 3181)
};
const env = {
  ...childEnvironment(process.env, { apiPort: ports.api, webPort: ports.web }, sandbox),
  NODE_ENV: "test",
  DATABASE_URL: `file:${db}`,
  KOSMORA_GRAPH_WORKSPACE_ENABLED: "false",
  RUNTIME_EMERGENCY_STOP: "false",
  NEXT_TELEMETRY_DISABLED: "1",
  TURBO_TELEMETRY_DISABLED: "1"
};
const report = {
  format: "kosmora-rehearsal-v1",
  source_checkout_sha: sourceSha ?? null,
  started_at: new Date().toISOString(),
  sandbox,
  ports,
  provider: "mock",
  database: db,
  low_disk_simulated: lowDisk,
  injected_failure: failAt ?? null,
  stages: [],
  status: "running",
  failed_stage: null,
  restore_command: null
};
const reportPath = reportDirOverride
  ? resolve(reportDirOverride, "rehearsal.json")
  : join(sandbox, "rehearsal.json");
const persistReport = () => {
  const directory = reportDirOverride ?? sandbox;
  mkdirSync(directory, { recursive: true });
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
};
const note = (stage, state, detail = {}) => {
  report.stages.push({ stage, state, at: new Date().toISOString(), ...detail });
  persistReport();
  if (failAt === stage && state === "start") {
    report.status = "failed";
    report.failed_stage = stage;
    report.reason = detail.reason ?? `Injected failure at stage ${stage}`;
    report.restore_command =
      "bash deploy/release/deploy-release.sh --rollback <previous-image-digest> <previous-db-snapshot>";
    persistReport();
    throw new Error(`[${stage}] ${report.reason}. Rollback: ${report.restore_command}`);
  }
};
const assertFreePort = (port) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (error) =>
      reject(new Error(`Rehearsal port ${port} could not be reserved: ${error.code ?? "unknown"}`))
    );
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });
const waitFor = async (url, predicate, timeoutMs = 25_000) => {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: "error" });
      const body = await response.json().catch(() => ({}));
      if (response.ok && predicate(response.status, body, response.headers)) return body;
      last = `${response.status} ${JSON.stringify(body)}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}; last: ${last}`);
};
const startProcess = (command, args, extraEnv, cwd = root) => {
  const child = spawn(command, args, {
    cwd,
    env: { ...env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  child.on("exit", (code) => (output += `\n[exited ${code}]\n`));
  return { child, output: () => output };
};
const stop = (child) =>
  new Promise((resolve, reject) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    const finish = () => {
      clearTimeout(killTimer);
      clearTimeout(deadline);
      resolve();
    };
    child.once("exit", finish);
    const killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
    const deadline = setTimeout(() => {
      child.removeListener("exit", finish);
      reject(new Error(`Rehearsal process ${child.pid} did not exit.`));
    }, 3500);
    child.kill("SIGTERM");
  });

let api;
let web;
try {
  note("prepare", "start");
  rmSync(sandbox, { recursive: true, force: true });
  mkdirSync(join(sandbox, "data"), { recursive: true });
  if (lowDisk) {
    // Modeling only: record the simulated free-space bound and the release's
    // required disk bytes. No real disk is filled and no system limit is changed.
    report.low_disk = {
      simulated_free_bytes: 64 * 1024 * 1024,
      behavior: "preflight must refuse before unpack or migration, with a clear message"
    };
    // Treat this as an injected failure at the prepare stage so every failure
    // report has an explicit stopping point and restore command.
    failAt = "prepare";
    note("prepare", "start", {
      low_disk: report.low_disk,
      reason:
        "LOW_DISK: need at least requirements.disk_bytes from build.json; " +
        "64 MiB free is below preflight threshold. No unpack, migration or start was attempted."
    });
    throw new Error(report.reason);
  }
  if (ports.api === ports.web) throw new Error("Rehearsal API and web ports must be distinct.");
  await Promise.all([assertFreePort(ports.api), assertFreePort(ports.web)]);
  note("prepare", "ok");

  note("migrate", "start");
  // Prefer the compiled migration entrypoint; fall back to tsx for source trees
  // that have not been built yet (the CI workflow runs `pnpm build` first).
  const compiledMigration = join(root, "packages/db/dist/migrate.js");
  const migrationArgs = existsSync(compiledMigration)
    ? [compiledMigration]
    : [
        "--require",
        join(root, "scripts/windows-node-user.cjs"),
        "--import",
        pathToFileURL(join(root, "apps/api/node_modules/tsx/dist/loader.mjs")).href,
        "packages/db/src/migrate.ts"
      ];
  const migration = spawn(process.execPath, migrationArgs, {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"]
  });
  let migrationOutput = "";
  migration.stdout.on("data", (c) => (migrationOutput += c));
  migration.stderr.on("data", (c) => (migrationOutput += c));
  const migrationCode = await new Promise((r) => migration.once("exit", r));
  if (migrationCode !== 0) throw new Error(`migrate failed (${migrationCode}): ${migrationOutput}`);
  const journal = JSON.parse(
    readFileSync(join(root, "packages/db/migrations/meta/_journal.json"), "utf8")
  );
  note("migrate", "ok", { migrations: journal.entries.length, last: journal.entries.at(-1).tag });

  note("api-start", "start");
  const apiEntry = join(root, "apps/api/dist/server.js");
  const hasBuild = existsSync(apiEntry);
  if (!hasBuild)
    throw new Error("apps/api/dist/server.js missing; run pnpm --filter @cosmora/api build first.");
  api = startProcess(process.execPath, [apiEntry]);
  note("api-start", "ok", { built: true, pid: api.child.pid });

  note("api-health", "start");
  const apiHealth = await waitFor(
    `http://127.0.0.1:${ports.api}/api/v1/health`,
    (status, body) => status === 200 && body.status === "ok" && body.database === "ok"
  );
  note("api-health", "ok", { health: apiHealth });
  const runtime = await waitFor(
    `http://127.0.0.1:${ports.api}/api/v1/model-runtime`,
    (status, body) => status === 200 && body.mode === "mock"
  );
  report.mock_runtime = runtime;

  note("web-start", "start");
  const webDir = join(root, "apps/web");
  if (!existsSync(join(webDir, ".next", "BUILD_ID"))) {
    throw new Error("apps/web/.next missing; run pnpm --filter @cosmora/web build first.");
  }
  const nextBin = join(webDir, "node_modules", "next", "dist", "bin", "next");
  web = startProcess(
    process.execPath,
    [nextBin, "start", "-H", "127.0.0.1", "-p", String(ports.web)],
    {
      COSMORA_API_ORIGIN: env.COSMORA_API_ORIGIN
    },
    webDir
  );
  note("web-start", "ok", { pid: web.child.pid });

  note("web-health", "start");
  await waitFor(
    `http://127.0.0.1:${ports.web}/`,
    (status, _body, headers) =>
      status === 200 && /^text\/html(?:;|$)/i.test(headers.get("content-type") ?? "")
  );
  const proxied = await waitFor(
    `http://127.0.0.1:${ports.web}/api/v1/health`,
    (status, body) => status === 200 && body.database === "ok"
  );
  note("web-health", "ok", { proxied_health: proxied });

  note("restart", "start");
  const firstApiPid = api.child.pid;
  await stop(api.child);
  api = startProcess(process.execPath, [apiEntry]);
  if (api.child.pid === firstApiPid) throw new Error("API process did not change on restart.");
  await waitFor(
    `http://127.0.0.1:${ports.api}/api/v1/health`,
    (status, body) => status === 200 && body.database === "ok"
  );
  note("restart", "ok", { previous_pid: firstApiPid, pid: api.child.pid });

  note("verify-version", "start");
  const dbHash = createHash("sha256").update(readFileSync(db)).digest("hex");
  report.database_sha256_after_restart = dbHash;
  note("verify-version", "ok", { database_sha256: dbHash });

  note("rollback", "start");
  // Without --rollback-root this stage checks a same-build recovery only.
  const restartedPid = api.child.pid;
  await stop(api.child);
  api = startProcess(process.execPath, [apiEntry]);
  if (api.child.pid === restartedPid) throw new Error("API process did not change on rollback.");
  const afterRollback = await waitFor(
    `http://127.0.0.1:${ports.api}/api/v1/health`,
    (status, body) => status === 200 && body.database === "ok"
  );
  const dbHashAfter = createHash("sha256").update(readFileSync(db)).digest("hex");
  if (dbHashAfter !== dbHash)
    throw new Error("Rollback changed the database; data safety violation.");
  note("rollback", "ok", {
    health: afterRollback,
    database_unchanged: true,
    same_build_only: true,
    previous_pid: restartedPid,
    pid: api.child.pid
  });

  report.status = "pass";
} catch (error) {
  if ((api && !report.stages.some((s) => s.stage === "api-health" && s.state === "ok")) || web) {
    report.child_output = {
      api: api?.output().slice(-4000) ?? null,
      web: web?.output().slice(-4000) ?? null
    };
  }
  if (!report.failed_stage) {
    report.status = "error";
    report.failed_stage = report.stages.findLast((entry) => entry.state === "start")?.stage ?? null;
    report.error = error instanceof Error ? error.message : String(error);
  }
  report.restore_command =
    report.restore_command ??
    "bash deploy/release/deploy-release.sh --rollback <previous-image-digest> <previous-db-snapshot>";
  process.exitCode = 1;
  process.stderr.write(`Rehearsal FAILED: ${report.error ?? `stage ${report.failed_stage}`}\n`);
} finally {
  const cleanup = await Promise.allSettled([stop(api?.child), stop(web?.child)]);
  const failure = cleanup.find((entry) => entry.status === "rejected");
  if (failure) {
    report.status = "error";
    report.cleanup_error =
      failure.reason instanceof Error ? failure.reason.message : "Cleanup failed.";
  }
  report.finished_at = new Date().toISOString();
  persistReport();
  process.stdout.write(JSON.stringify(report, null, 2) + "\n", () => {
    process.exit(report.status === "pass" ? 0 : 1);
  });
}
