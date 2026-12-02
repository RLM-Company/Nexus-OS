"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { parseLiveOrigin, runPackagedLiveSmoke } = require("../ci/gui-acceptance-live.cjs");

test("parseLiveOrigin accepts only credential-free non-loopback https origins", () => {
  assert.equal(parseLiveOrigin("https://kosmora.example"), "https://kosmora.example");
  assert.equal(
    parseLiveOrigin("https://kosmora.example:8443/workspace?next=1#frag"),
    "https://kosmora.example:8443"
  );
  assert.throws(() => parseLiveOrigin(""), /KOSMORA_LIVE_ORIGIN/);
  assert.throws(() => parseLiveOrigin("   "), /KOSMORA_LIVE_ORIGIN/);
  assert.throws(() => parseLiveOrigin("not a url"), /valid URL/);
  assert.throws(() => parseLiveOrigin("http://kosmora.example"), /https/);
  assert.throws(() => parseLiveOrigin("https://127.0.0.1:8443"), /loopback/);
  assert.throws(() => parseLiveOrigin("https://localhost:8443"), /loopback/);
  assert.throws(() => parseLiveOrigin("https://[::1]:8443"), /loopback/);
  assert.throws(() => parseLiveOrigin("https://owner:secret@kosmora.example"), /credentials/);
});

test("runPackagedLiveSmoke refuses guard violations and bad origins before spawning anything", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kosmora-gui-live-guard-"));
  const runnerTemp = path.join(tempDir, "runner-temp");
  fs.mkdirSync(runnerTemp);
  const workRoot = path.join(runnerTemp, "work");
  fs.mkdirSync(workRoot);
  const environment = {
    GITHUB_ACTIONS: "true",
    RUNNER_ENVIRONMENT: "github-hosted",
    RUNNER_TEMP: runnerTemp
  };
  const runLiveSmoke = (overrides) =>
    runPackagedLiveSmoke({
      appExePath: missingApp,
      workRoot,
      origin: "https://kosmora.example",
      environment,
      platform: "win32",
      ...overrides
    });
  const missingApp = path.join(workRoot, "Kosmora.exe");
  try {
    // Work root outside RUNNER_TEMP, and RUNNER_TEMP itself, are refused.
    const outsideRoot = fs.mkdtempSync(path.join(tempDir, "outside-"));
    await assert.rejects(() => runLiveSmoke({ workRoot: outsideRoot }), /within RUNNER_TEMP/);
    await assert.rejects(() => runLiveSmoke({ workRoot: runnerTemp }), /within RUNNER_TEMP/);

    // The executable must exist and be the installed Kosmora inside the work root.
    await assert.rejects(() => runLiveSmoke(), /was not found/);
    const notKosmora = path.join(workRoot, "Other.exe");
    fs.writeFileSync(notKosmora, "");
    await assert.rejects(() => runLiveSmoke({ appExePath: notKosmora }), /inside the work root/);
    const strayExe = path.join(runnerTemp, "Kosmora.exe");
    fs.writeFileSync(strayExe, "");
    await assert.rejects(() => runLiveSmoke({ appExePath: strayExe }), /inside the work root/);

    // Invalid origins are rejected after the guards, before any spawn.
    const app = path.join(workRoot, "Kosmora.exe");
    fs.writeFileSync(app, "");
    await assert.rejects(
      () => runLiveSmoke({ appExePath: app, origin: "http://kosmora.example" }),
      /https/
    );
    await assert.rejects(
      () => runLiveSmoke({ appExePath: app, origin: "https://127.0.0.1:8443" }),
      /loopback/
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("live receipt retains window events and never serializes URLs or raw errors", () => {
  const { EventEmitter } = require("node:events");
  const { observeLiveNavigation, sanitizeLiveReport } = require("../gui-acceptance.cjs");
  assert.deepEqual(
    sanitizeLiveReport({ phase: "live-smoke", stage: "configuration-validated" }).events,
    [{ stage: "configuration-validated" }]
  );
  const webContents = new EventEmitter();
  const origin = "https://private.invalid";
  const events = [];
  const stop = observeLiveNavigation({ webContents }, origin, (stage, details) =>
    events.push({ stage, ...details })
  );
  webContents.emit("will-redirect", { isMainFrame: true, url: origin + "/login?private=1" });
  webContents.emit("did-navigate", {}, origin + "/login?private=1", 200);
  webContents.emit(
    "did-fail-load",
    {},
    -202,
    "secret error",
    "https://other.invalid/private",
    true
  );
  events.push({
    stage: "login-unconfirmed",
    route: "connection",
    loading: false,
    windowVisible: true,
    code: "LOGIN_TIMEOUT",
    url: origin
  });
  stop();
  webContents.emit("did-navigate", {}, origin, 500);
  assert.deepEqual(sanitizeLiveReport({ events, origin }), {
    schemaVersion: 2,
    phase: "live-smoke",
    ok: false,
    events: [
      { stage: "redirect", route: "login" },
      { stage: "document", route: "login", httpStatus: 200 },
      { stage: "navigation-failed", route: "foreign", netError: -202 },
      {
        stage: "login-unconfirmed",
        route: "connection",
        loading: false,
        windowVisible: true,
        code: "LOGIN_TIMEOUT"
      }
    ]
  });
});

test("live acceptance requires an ordered health, login and successful document receipt", () => {
  const { sanitizeLiveReport } = require("../gui-acceptance.cjs");
  const start = { stage: "connection-dispatched" };
  const publicHealth = { stage: "health", httpStatus: 200 };
  const privateHealth = { stage: "health", httpStatus: 401 };
  const loginProbe = { stage: "login-probe", httpStatus: 200 };
  const navigation = { stage: "navigation-started" };
  const document = { stage: "document", route: "login", httpStatus: 200 };
  const verify = (events) =>
    sanitizeLiveReport({
      phase: "live-smoke",
      ok: true,
      landedOnLogin: true,
      originPersisted: true,
      events
    }).ok;

  assert.equal(verify([start, publicHealth, navigation, document]), true);
  assert.equal(verify([start, privateHealth, loginProbe, navigation, document]), true);
  assert.equal(verify([start, privateHealth, navigation, document]), false);
  assert.equal(verify([start, loginProbe, privateHealth, navigation, document]), false);
  assert.equal(verify([start, publicHealth, document, navigation]), false);
  assert.equal(verify([start, publicHealth, navigation, { ...document, httpStatus: 503 }]), false);
  assert.equal(
    verify([start, publicHealth, navigation, { ...document, httpStatus: undefined }]),
    false
  );
  assert.equal(
    verify([start, publicHealth, navigation, document, start, navigation, document]),
    false
  );
  assert.equal(verify([start, { stage: "health", code: "TLS" }, navigation, document]), false);
  assert.equal(verify([start, { stage: "health", code: "DNS" }, navigation, document]), false);
});
