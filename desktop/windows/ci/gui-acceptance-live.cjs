"use strict";

// Live-server acceptance smoke driver (LIVE_ACCEPTANCE_PLAN_RU.md): connects a
// freshly installed packaged Kosmora client to a real https origin WITHOUT
// credentials and asserts the honest unauthenticated state (/login redirect,
// origin persisted, no crash). The origin comes from the KOSMORA_LIVE_ORIGIN
// CI secret and is never written to the public log or report. The workflow step must set the
// remote-origin env gate KOSMORA_GUI_ACCEPTANCE_ALLOW_REMOTE_ORIGIN=1; the
// packaged app independently re-validates both opt-ins and refuses a loopback
// origin. Exclusive to disposable GitHub-hosted Windows runners - never a
// developer's or the owner's machine.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { assertGuiAcceptanceEnvironment, sanitizeLiveReport } = require("../gui-acceptance.cjs");

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

function parseLiveOrigin(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("KOSMORA_LIVE_ORIGIN is required for the live acceptance smoke.");
  }
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("KOSMORA_LIVE_ORIGIN is not a valid URL.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("KOSMORA_LIVE_ORIGIN must use https for a live server.");
  }
  if (LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      "KOSMORA_LIVE_ORIGIN must not point at a loopback host; loopback runs are covered by the fixture acceptance."
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error("KOSMORA_LIVE_ORIGIN must not contain credentials.");
  }
  // Normalized schema://host:port - no path, query or hash ever reaches disk.
  return parsed.origin;
}

function runProcess(exePath, args, env, timeoutMs = 150000) {
  return new Promise((resolve, reject) => {
    const child = spawn(exePath, args, {
      env: { ...process.env, ...env },
      stdio: "ignore",
      windowsHide: true
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("PROCESS_TIMEOUT"));
    }, timeoutMs);
    child.once("error", () => {
      clearTimeout(timer);
      reject(new Error("PROCESS_START_FAILED"));
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

function resolveRunPaths({ appExePath, workRoot, environment, platform }) {
  assertGuiAcceptanceEnvironment({ isPackaged: true, environment, platform });
  const runnerRoot = fs.realpathSync(environment.RUNNER_TEMP);
  const root = fs.realpathSync(workRoot);
  const rootRelative = path.relative(runnerRoot, root);
  if (!rootRelative || rootRelative.startsWith("..") || path.isAbsolute(rootRelative))
    throw new Error("Live smoke work root must be within RUNNER_TEMP.");
  const resolvedApp = path.resolve(appExePath);
  if (!fs.existsSync(resolvedApp)) {
    throw new Error(`Installed Kosmora executable was not found: ${resolvedApp}`);
  }
  const appRelative = path.relative(root, fs.realpathSync(resolvedApp));
  if (
    !appRelative ||
    appRelative.startsWith("..") ||
    path.isAbsolute(appRelative) ||
    path.basename(resolvedApp) !== "Kosmora.exe"
  )
    throw new Error("Live smoke executable must be the installed Kosmora inside the work root.");
  return { runnerRoot, root, resolvedApp };
}

async function runPackagedLiveSmoke({
  appExePath,
  workRoot,
  origin,
  environment = process.env,
  platform = process.platform
}) {
  const { runnerRoot, resolvedApp } = resolveRunPaths({
    appExePath,
    workRoot,
    environment,
    platform
  });
  const liveOrigin = parseLiveOrigin(origin);
  const reportPath = path.join(runnerRoot, "cosmora-gui-acceptance-live-report.json");

  const tempDir = os.tmpdir();
  const runId = `${Date.now()}-${process.pid}`;
  const configPath = path.join(tempDir, `cosmora-gui-acceptance-config-${runId}.json`);
  const outputPath = path.join(tempDir, `cosmora-gui-acceptance-live-${runId}.json`);
  // The config opt-in half of the double gate; the env half must be provided
  // by the workflow step and is re-validated inside the packaged app.
  fs.writeFileSync(
    configPath,
    JSON.stringify({ phase: "live-smoke", origin: liveOrigin, remoteOrigin: true }),
    "utf8"
  );

  let processExitCode = null;
  let code = "REPORT_UNAVAILABLE";
  try {
    try {
      processExitCode = await runProcess(resolvedApp, ["--cosmora-gui-acceptance"], {
        COSMORA_GUI_ACCEPTANCE_CONFIG: configPath,
        COSMORA_GUI_ACCEPTANCE_OUTPUT: outputPath
      });
    } catch (error) {
      code = error.message === "PROCESS_TIMEOUT" ? "PROCESS_TIMEOUT" : "PROCESS_START_FAILED";
    }
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    } catch {
      // The process may fail before writing its first checkpoint.
    }
    const report = sanitizeLiveReport(raw);
    if (processExitCode !== 0 || !report.ok) {
      report.ok = false;
      const failure = report.events.findLast(
        (event) => event.code && event.code !== "LOGIN_TIMEOUT"
      );
      code =
        failure?.code ??
        report.events.findLast((event) => event.code)?.code ??
        (raw ? "SMOKE_UNCONFIRMED" : code);
      report.code = code;
      report.processExitCode = processExitCode;
    }
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    if (!report.ok)
      throw new Error(
        `Live acceptance smoke failed: ${code}; stages: ${JSON.stringify(report.events)}`
      );
    return report;
  } finally {
    fs.rmSync(configPath, { force: true });
    fs.rmSync(outputPath, { force: true });
  }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const appIndex = args.indexOf("--app");
  const workRootIndex = args.indexOf("--work-root");
  const appExePath = appIndex >= 0 ? args[appIndex + 1] : null;
  const workRoot = workRootIndex >= 0 ? args[workRootIndex + 1] : null;
  if (!appExePath || !workRoot) {
    console.error("Usage: node ci/gui-acceptance-live.cjs --app <Kosmora.exe> --work-root <dir>");
    process.exitCode = 2;
  } else {
    runPackagedLiveSmoke({
      appExePath,
      workRoot,
      origin: process.env.KOSMORA_LIVE_ORIGIN
    })
      .then(() => {
        process.stdout.write("Live acceptance smoke OK: login confirmed and origin persisted\n");
      })
      .catch((error) => {
        console.error(error instanceof Error ? error.stack || error.message : error);
        process.exitCode = 1;
      });
  }
}

module.exports = { parseLiveOrigin, runPackagedLiveSmoke };
