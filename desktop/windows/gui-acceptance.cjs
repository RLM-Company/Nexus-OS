"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { writeAtomicJson } = require("./desktop-state.cjs");
const { safeWorkspaceRoute } = require("./desktop-recovery.cjs");

const GUI_ACCEPTANCE_FLAG = "--cosmora-gui-acceptance";
const LOOPBACK_ORIGIN = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;
const FILE_PATTERN = /^cosmora-gui-acceptance-[a-z0-9._-]+\.json$/i;

function isGuiAcceptanceMode(argv = process.argv) {
  return Array.isArray(argv) && argv.includes(GUI_ACCEPTANCE_FLAG);
}

function assertGuiAcceptanceEnvironment({
  isPackaged,
  platform = process.platform,
  environment = process.env
}) {
  if (!isPackaged) throw new Error("GUI acceptance mode requires a packaged Kosmora build.");
  if (
    platform !== "win32" ||
    environment.GITHUB_ACTIONS !== "true" ||
    environment.RUNNER_ENVIRONMENT !== "github-hosted" ||
    !environment.RUNNER_TEMP
  )
    throw new Error("GUI acceptance requires a disposable GitHub-hosted Windows runner.");
}

function resolveTempJsonPath(filePath, tempDir, label) {
  if (typeof filePath !== "string" || !filePath.trim()) {
    throw new Error(`${label} path is required.`);
  }
  if (typeof tempDir !== "string" || !tempDir.trim()) {
    throw new Error("A temporary directory is required for GUI acceptance.");
  }
  const resolvedRoot = path.resolve(tempDir);
  const resolvedTarget = path.resolve(filePath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (
    !relative ||
    relative.startsWith("..") ||
    path.isAbsolute(relative) ||
    path.dirname(relative) !== "."
  ) {
    throw new Error(`${label} must be a direct child of the OS temporary directory.`);
  }
  if (!FILE_PATTERN.test(path.basename(resolvedTarget))) {
    throw new Error(`${label} filename does not match the allowed pattern.`);
  }
  return resolvedTarget;
}

function readGuiAcceptanceConfig({
  isPackaged,
  configPath = process.env.COSMORA_GUI_ACCEPTANCE_CONFIG,
  outputPath = process.env.COSMORA_GUI_ACCEPTANCE_OUTPUT,
  tempDir,
  platform = process.platform,
  environment = process.env
}) {
  assertGuiAcceptanceEnvironment({ isPackaged, platform, environment });
  const resolvedConfig = resolveTempJsonPath(configPath, tempDir, "GUI acceptance config");
  const resolvedOutput = resolveTempJsonPath(outputPath, tempDir, "GUI acceptance output");
  if (resolvedConfig === resolvedOutput || fs.statSync(resolvedConfig).size > 64000)
    throw new Error("Invalid GUI acceptance config/output files.");
  const raw = JSON.parse(fs.readFileSync(resolvedConfig, "utf8"));
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid GUI acceptance config object.");
  }
  // A non-loopback origin is accepted only with both explicit opt-ins: the
  // config flag and the environment gate. This keeps fixture runs (and CI)
  // on the loopback by default while allowing an owner-directed live-server
  // acceptance run on a disposable runner (LIVE_ACCEPTANCE_PLAN_RU.md).
  const rawOrigin = String(raw.origin || "");
  const remoteOrigin =
    raw.remoteOrigin === true && environment.KOSMORA_GUI_ACCEPTANCE_ALLOW_REMOTE_ORIGIN === "1";
  if (remoteOrigin && !/^https:\/\//i.test(rawOrigin)) {
    throw new Error("GUI acceptance remote origin requires an https URL.");
  }
  if (!remoteOrigin && !LOOPBACK_ORIGIN.test(rawOrigin)) {
    throw new Error(
      "GUI acceptance requires a loopback http://127.0.0.1:<port> fixture origin " +
        "(a live-server origin additionally needs remoteOrigin: true and " +
        "KOSMORA_GUI_ACCEPTANCE_ALLOW_REMOTE_ORIGIN=1)."
    );
  }
  if (
    raw.phase !== "first-launch" &&
    raw.phase !== "relaunch-and-recovery" &&
    raw.phase !== "live-smoke"
  ) {
    throw new Error("Invalid GUI acceptance phase.");
  }
  if (raw.phase === "live-smoke") {
    // The live smoke never touches fixture-only state (login form, drafts,
    // downloads): it must prove the packaged app reaches a real Kosmora
    // server without credentials and lands on its honest /login page.
    if (!remoteOrigin) {
      throw new Error(
        "live-smoke requires remoteOrigin: true with KOSMORA_GUI_ACCEPTANCE_ALLOW_REMOTE_ORIGIN=1."
      );
    }
    let liveHost = "";
    try {
      liveHost = new URL(rawOrigin).hostname.toLowerCase();
    } catch {
      throw new Error("live-smoke requires a valid https live-server origin.");
    }
    if (
      liveHost === "127.0.0.1" ||
      liveHost === "localhost" ||
      liveHost === "[::1]" ||
      liveHost === "::1"
    ) {
      throw new Error("live-smoke requires a non-loopback live-server origin.");
    }
  } else {
    if (
      typeof raw.workspaceRoute !== "string" ||
      safeWorkspaceRoute(raw.workspaceRoute) !== raw.workspaceRoute
    ) {
      throw new Error("Invalid GUI acceptance workspaceRoute.");
    }
    if (typeof raw.draftScope !== "string" || !raw.draftScope.trim()) {
      throw new Error("Invalid GUI acceptance draftScope.");
    }
    if (typeof raw.draftText !== "string" || !raw.draftText.trim()) {
      throw new Error("Invalid GUI acceptance draftText.");
    }
  }
  const runnerRoot = path.resolve(environment.RUNNER_TEMP);
  const downloadDirectory =
    raw.phase === "live-smoke" || typeof raw.downloadDirectory !== "string"
      ? ""
      : path.resolve(raw.downloadDirectory);
  if (raw.phase !== "live-smoke") {
    const downloadRelative = path.relative(runnerRoot, downloadDirectory);
    if (
      !downloadDirectory ||
      !downloadRelative ||
      downloadRelative.startsWith("..") ||
      path.isAbsolute(downloadRelative)
    )
      throw new Error("GUI acceptance downloads must stay within RUNNER_TEMP.");
  }
  return {
    phase: raw.phase,
    origin: raw.origin,
    remoteOrigin,
    workspaceRoute: raw.workspaceRoute,
    draftScope: raw.draftScope,
    draftText: raw.draftText,
    downloadDirectory,
    outputPath: resolvedOutput
  };
}

function writeGuiAcceptanceReport({ outputPath, tempDir, payload }) {
  const resolvedOutput = resolveTempJsonPath(outputPath, tempDir, "GUI acceptance output");
  writeAtomicJson(resolvedOutput, payload);
}

async function waitFor(
  predicate,
  { timeoutMs = 20000, intervalMs = 100, label = "condition" } = {}
) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError instanceof Error ? `: ${lastError.message}` : ""}`
  );
}

const liveStages = new Set([
  "configuration-validated",
  "connection-page-ready",
  "connection-dispatched",
  "health",
  "login-probe",
  "origin-selected",
  "navigation-started",
  "navigation-loaded",
  "navigation-failed",
  "redirect",
  "document",
  "origin-persisted",
  "login-unconfirmed",
  "connected-to-live-login",
  "ready"
]);
const liveCodes = new Set([
  "HTTP_REDIRECT",
  "HTTP_STATUS",
  "HTTP_LOGIN_INSTEAD_OF_API",
  "HTTP_CONTENT_TYPE",
  "TIMEOUT",
  "TLS",
  "DNS",
  "CONNECTION_REFUSED",
  "NETWORK",
  "NAVIGATION_ABORTED",
  "LOGIN_TIMEOUT",
  "LOGIN_EVIDENCE_MISSING",
  "LOGIN_UI"
]);
const liveRoutes = new Set(["connection", "login", "root", "same-origin", "foreign", "unknown"]);

function liveRoute(url, origin) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:" && parsed.pathname.endsWith("/connection.html"))
      return "connection";
    if (parsed.origin !== origin) return "foreign";
    if (parsed.pathname === "/login" || parsed.pathname === "/login/") return "login";
    return parsed.pathname === "/" ? "root" : "same-origin";
  } catch {
    return "unknown";
  }
}

function sanitizeLiveEvent(value) {
  if (!liveStages.has(value?.stage)) return null;
  const event = { stage: value.stage };
  if (liveCodes.has(value.code)) event.code = value.code;
  if (liveRoutes.has(value.route)) event.route = value.route;
  if (Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599)
    event.httpStatus = value.httpStatus;
  if (Number.isInteger(value.netError) && value.netError >= -999 && value.netError < 0)
    event.netError = value.netError;
  if (typeof value.windowVisible === "boolean") event.windowVisible = value.windowVisible;
  if (typeof value.loading === "boolean") event.loading = value.loading;
  return event;
}

function liveLoginFailure(events) {
  const success = (status) => Number.isInteger(status) && status >= 200 && status < 300;
  const start = events.findLastIndex((event) => event.stage === "connection-dispatched");
  if (start < 0) return "LOGIN_EVIDENCE_MISSING";
  const attempt = events.slice(start + 1);
  const navigation = attempt.findIndex((event) => event.stage === "navigation-started");
  if (navigation < 0) return "LOGIN_EVIDENCE_MISSING";
  const probes = attempt.slice(0, navigation);
  const health = probes.findLastIndex(
    (event) => event.stage === "health" && Number.isInteger(event.httpStatus)
  );
  if (health < 0) return "LOGIN_EVIDENCE_MISSING";
  const healthStatus = probes[health].httpStatus;
  if (healthStatus === 401) {
    const login = probes
      .slice(health + 1)
      .findLast((event) => event.stage === "login-probe" && Number.isInteger(event.httpStatus));
    if (!login) return "LOGIN_EVIDENCE_MISSING";
    if (!success(login.httpStatus)) return "HTTP_STATUS";
  } else if (!success(healthStatus)) return "HTTP_STATUS";
  const document = attempt.slice(navigation + 1).findLast((event) => event.stage === "document");
  if (document?.route !== "login" || !Number.isInteger(document.httpStatus))
    return "LOGIN_EVIDENCE_MISSING";
  return success(document.httpStatus) ? null : "HTTP_STATUS";
}

function sanitizeLiveReport(raw) {
  const rawEvents = Array.isArray(raw?.events) ? raw.events.slice(-32) : [{ stage: raw?.stage }];
  const events = rawEvents.map(sanitizeLiveEvent).filter(Boolean);
  return {
    schemaVersion: 2,
    phase: "live-smoke",
    ok:
      raw?.ok === true &&
      raw.phase === "live-smoke" &&
      raw.landedOnLogin === true &&
      raw.originPersisted === true &&
      liveLoginFailure(events) === null,
    events
  };
}

function observeLiveNavigation(win, origin, observe) {
  const handlers = {
    "will-redirect": (event, url, _inPlace, isMainFrame) => {
      if ((event.isMainFrame ?? isMainFrame) === false) return;
      observe("redirect", { route: liveRoute(event.url ?? url, origin) });
    },
    "did-navigate": (_event, url, httpStatus) => {
      observe("document", { route: liveRoute(url, origin), httpStatus });
    },
    "did-fail-load": (_event, netError, _description, url, isMainFrame) => {
      if (isMainFrame) observe("navigation-failed", { route: liveRoute(url, origin), netError });
    }
  };
  for (const [name, handler] of Object.entries(handlers)) win.webContents.on(name, handler);
  return () => {
    for (const [name, handler] of Object.entries(handlers))
      win.webContents.removeListener(name, handler);
  };
}

async function runPackagedGuiAcceptance({
  app,
  getMainWindow,
  getDownloadWindow,
  preferences,
  downloadCenter,
  readSavedOrigin,
  setConnectionObserver
}) {
  const tempDir = app.getPath("temp");
  const config = readGuiAcceptanceConfig({
    isPackaged: app.isPackaged,
    tempDir
  });
  const checkpoint = (stage) =>
    writeGuiAcceptanceReport({
      outputPath: config.outputPath,
      tempDir,
      payload: { schemaVersion: 1, phase: config.phase, ok: false, stage }
    });
  checkpoint("configuration-validated");

  if (config.downloadDirectory) {
    fs.mkdirSync(config.downloadDirectory, { recursive: true });
    preferences.update({
      downloadDirectory: config.downloadDirectory,
      askWhereToSave: false,
      restorePage: true
    });
  }

  if (config.phase === "live-smoke") {
    // Unauthenticated live-server connectivity smoke (LIVE_ACCEPTANCE_PLAN_RU.md,
    // scenario matrix): prove the packaged app can reach the real https origin
    // and land on its honest /login page WITHOUT any owner credentials, then
    // stop. No drafts, downloads or workspace access ever happen in this phase.
    const win = await waitFor(
      () => {
        const w = getMainWindow();
        return w &&
          !w.isDestroyed() &&
          !w.webContents.isLoading() &&
          w.webContents.getURL().endsWith("/connection.html")
          ? w
          : null;
      },
      { label: "initial connection.html load", timeoutMs: 45000 }
    );

    const setupState = await win.webContents.executeJavaScript(
      `window.cosmoraDesktop.getConnectionState()`
    );
    if (setupState.mode !== "setup") {
      throw new Error(`Expected setup mode for live smoke, got ${setupState.mode}`);
    }
    const events = [{ stage: "configuration-validated" }];
    const save = (extra = {}) =>
      writeGuiAcceptanceReport({
        outputPath: config.outputPath,
        tempDir,
        payload: { schemaVersion: 2, phase: "live-smoke", ok: false, events, ...extra }
      });
    const windowState = () =>
      win.isDestroyed()
        ? { route: "unknown", windowVisible: false, loading: false }
        : {
            route: liveRoute(win.webContents.getURL(), config.origin),
            windowVisible: win.isVisible(),
            loading: win.webContents.isLoading()
          };
    const observe = (stage, detail) => {
      const event = sanitizeLiveEvent({ stage, ...detail });
      if (!event) return;
      events.push(event);
      if (events.length > 32) events.shift();
      save();
    };
    observe("connection-page-ready", windowState());
    const stopObserving = observeLiveNavigation(win, config.origin, observe);
    setConnectionObserver(observe);
    try {
      observe("connection-dispatched");
      await win.webContents.executeJavaScript(
        `(() => {
          void window.cosmoraDesktop.connect({ origin: ${JSON.stringify(config.origin)} });
          return true;
        })()`
      );
      try {
        await waitFor(
          () => {
            const state = windowState();
            return !state.loading && state.route === "login";
          },
          { label: "live origin /login redirect", timeoutMs: 45000 }
        );
      } catch {
        observe("login-unconfirmed", { ...windowState(), code: "LOGIN_TIMEOUT" });
        throw new Error("Live login was not confirmed. Inspect the smoke stages.");
      }
      const loginFailure = liveLoginFailure(events);
      if (loginFailure) {
        observe("login-unconfirmed", { ...windowState(), code: loginFailure });
        throw new Error("The live login has no verified health and document sequence.");
      }
      observe("connected-to-live-login", windowState());

      const bridgeCheck = await win.webContents.executeJavaScript(
        `({
          hasConnectionBridge: typeof window.cosmoraDesktop !== "undefined",
          hasDraftBridge: typeof window.kosmoraDesktopDraft === "object"
        })`
      );
      if (bridgeCheck.hasConnectionBridge || !bridgeCheck.hasDraftBridge) {
        observe("login-unconfirmed", { ...windowState(), code: "LOGIN_UI" });
        throw new Error("Unexpected bridge exposure on live login.");
      }

      await waitFor(() => readSavedOrigin().origin === config.origin, {
        label: "persisted live origin",
        timeoutMs: 45000
      });
      observe("ready", windowState());
      save({ ok: true, landedOnLogin: true, originPersisted: true });
    } finally {
      setConnectionObserver(undefined);
      stopObserving();
    }

    app.quit();
    return;
  }

  if (config.phase === "first-launch") {
    const win = await waitFor(
      () => {
        const w = getMainWindow();
        return w &&
          !w.isDestroyed() &&
          !w.webContents.isLoading() &&
          w.webContents.getURL().endsWith("/connection.html")
          ? w
          : null;
      },
      { label: "initial connection.html load" }
    );

    const setupState = await win.webContents.executeJavaScript(
      `window.cosmoraDesktop.getConnectionState()`
    );
    if (setupState.mode !== "setup") {
      throw new Error(`Expected setup mode on first launch, got ${setupState.mode}`);
    }

    checkpoint("connection-page-ready");
    const modeEndpoint = `${config.origin}/test-control/mode`;
    for (const [mode, message] of [
      ["html-health", "страницу входа вместо API"],
      ["failed-login-document", "HTTP 503"]
    ]) {
      await fetch(`${modeEndpoint}?state=${mode}`, { method: "POST" });
      await win.webContents.executeJavaScript(
        `(() => {
          document.querySelector("#origin").value = ${JSON.stringify(config.origin)};
          document.querySelector("#connection-form").requestSubmit();
        })()`
      );
      await waitFor(
        async () => {
          if (win.webContents.isLoading() || !win.webContents.getURL().endsWith("/connection.html"))
            return false;
          return win.webContents.executeJavaScript(
            `(() => {
              const alert = document.querySelector("#error");
              return alert.getClientRects().length > 0 && alert.textContent.includes(${JSON.stringify(message)});
            })()`
          );
        },
        { label: `visible connection failure for ${mode}` }
      );
      if (readSavedOrigin().saved) throw new Error(`Failed connection ${mode} persisted a server.`);
    }
    await fetch(modeEndpoint + "?state=online", { method: "POST" });
    checkpoint("failed-login-document-recovered");
    const connectionTrace = [];
    const trace = (stage, detail) => {
      const event = sanitizeLiveEvent({ stage, ...detail });
      if (event) connectionTrace.push(event);
    };
    const stopTracing = observeLiveNavigation(win, config.origin, trace);
    setConnectionObserver(trace);
    try {
      await win.webContents.executeJavaScript(
        `(() => {
          void window.cosmoraDesktop.connect({ origin: ${JSON.stringify(config.origin)} });
          return true;
        })()`
      );
      await waitFor(
        () =>
          !win.webContents.isLoading() &&
          liveRoute(win.webContents.getURL(), config.origin) === "login",
        { label: "redirect to /login page" }
      );
      checkpoint("connected-to-login");
      await waitFor(() => readSavedOrigin().origin === config.origin, {
        label: "persisted origin after connection"
      });
      trace("ready", {
        route: "login",
        windowVisible: win.isVisible(),
        loading: win.webContents.isLoading()
      });
    } finally {
      setConnectionObserver(undefined);
      stopTracing();
    }

    const bridgeCheck = await win.webContents.executeJavaScript(
      `({
        hasConnectionBridge: typeof window.cosmoraDesktop !== "undefined",
        hasDraftBridge: typeof window.kosmoraDesktopDraft === "object"
      })`
    );
    if (bridgeCheck.hasConnectionBridge || !bridgeCheck.hasDraftBridge) {
      throw new Error(
        `Unexpected remote bridge exposure on /login: ${JSON.stringify(bridgeCheck)}`
      );
    }

    await win.webContents.executeJavaScript(
      `(() => {
        const form = document.querySelector("#login-form");
        if (!form) throw new Error("Missing #login-form");
        form.submit();
        return true;
      })()`
    );

    await waitFor(
      () =>
        !win.webContents.isLoading() &&
        win.webContents.getURL() === `${config.origin}${config.workspaceRoute}`,
      { label: "authenticated workspace route after login" }
    );

    await waitFor(() => preferences.get().lastPath === config.workspaceRoute, {
      label: "persisted workspace lastPath"
    });
    checkpoint("authenticated-workspace");
    const nativeForma = await win.webContents.executeJavaScript(`(async () => {
      const api = window.kosmoraDesktopForma;
      if (!api || !Object.isFrozen(api)) throw Error("Missing bounded Forma bridge");
      const status = await api.request({ action: "status" });
      if (!status.ok || !status.installed) throw Error("Pinned Forma runtime missing");
      const scope = "ci:forma", source = 'body = box(2, 1, 1) | bevel("all", 0.1)';
      const built = await api.request({ action: "build", scope, source, id: crypto.randomUUID() });
      if (!built.ok || !built.record || built.record.engine !== "forma-3d@0.4.5")
        throw Error("Native Forma build failed: " + built.message);
      if (built.record.files.length !== 3) throw Error("Missing Forma exports");
      const history = await api.request({ action: "history", scope });
      if (!history.ok || history.records.length !== 1) throw Error("Forma history missing");
      const failed = await api.request({ action: "build", scope, source: "invalid shape !!!", id: crypto.randomUUID() });
      if (failed.ok) throw Error("Invalid Forma source accepted");
      const retained = await api.request({ action: "history", scope });
      if (retained.records[0].id !== built.record.id) throw Error("Failed edit lost model");
      return { ok: true, engine: built.record.engine, source_sha256: built.record.source_sha256,
        files: built.record.files.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 })) };
    })()`);
    checkpoint("native-forma-fixture-completed");
    const nativeFormaAgent = await win.webContents.executeJavaScript(`(async () => {
      const result = await window.kosmoraDesktopForma.request({ action: "agent", scope: "ci:forma-agent", id: crypto.randomUUID(),
        goal: "Ящик шириной 3, высотой 2, глубиной 1 метр", dimensions: [3,2,1], source: "body = box(2,1,1)" });
      if (!result.ok || result.agent.status !== "completed") throw Error("Native Forma agent failed: " + result.message);
      if (JSON.stringify(result.record.analysis.bounds.size) !== "[3,2,1]") throw Error("Wrong model dimensions accepted");
      if (result.agent.calls !== 4 || result.agent.builds !== 2 || result.record.assessment.preview_used !== false)
        throw Error("Agent did not reject and repair the wrong-size model");
      return { ok: true, model: "deterministic CI fixture, no paid calls", engine: result.record.engine,
        calls: result.agent.calls, builds: result.agent.builds, dimensions: result.record.analysis.bounds.size,
        source_sha256: result.record.source_sha256, coordinates: result.record.analysis.coordinate_system };
    })()`);
    checkpoint("native-forma-agent-fixture-completed");
    const nativeBrowser =
      await require("./browser/native-acceptance.cjs").runNativeBrowserAcceptance({
        app,
        origin: config.origin
      });
    checkpoint("native-browser-fixture-completed");
    const nativePdf =
      await require("./document-reader/native-acceptance.cjs").runNativePdfAcceptance({ app });
    checkpoint("native-pdf-fixture-completed");

    const draftResult = await win.webContents.executeJavaScript(
      `(async () => {
        const initial = await window.kosmoraDesktopDraft.load(${JSON.stringify(config.draftScope)});
        if (!initial.ok || initial.text !== "") {
          throw new Error("Expected empty initial draft: " + JSON.stringify(initial));
        }
        const saved = await window.kosmoraDesktopDraft.save(
          ${JSON.stringify(config.draftScope)},
          ${JSON.stringify(config.draftText)}
        );
        if (!saved.ok) {
          throw new Error("Failed to save DPAPI draft: " + JSON.stringify(saved));
        }
        const loaded = await window.kosmoraDesktopDraft.load(${JSON.stringify(config.draftScope)});
        return loaded;
      })()`
    );
    if (!draftResult?.ok || draftResult.text !== config.draftText) {
      throw new Error(`Draft roundtrip in renderer failed: ${JSON.stringify(draftResult)}`);
    }
    checkpoint("encrypted-draft-roundtrip");

    await fetch(`${config.origin}/test-control/identity-redirect?enabled=true`, { method: "POST" });
    const redirectedSave = await win.webContents.executeJavaScript(
      `window.kosmoraDesktopDraft.save(${JSON.stringify(config.draftScope)}, "MUST NOT OVERWRITE")`
    );
    if (redirectedSave?.ok)
      throw new Error("Identity redirect enabled a cached-owner draft write.");
    await fetch(`${config.origin}/test-control/identity-redirect?enabled=false`, {
      method: "POST"
    });
    const afterRedirect = await win.webContents.executeJavaScript(
      `window.kosmoraDesktopDraft.load(${JSON.stringify(config.draftScope)})`
    );
    if (!afterRedirect?.ok || afterRedirect.text !== config.draftText)
      throw new Error(
        "Identity redirect changed the protected draft or prevented fresh login verification."
      );
    checkpoint("native-identity-redirect-denied");

    const downloadDir = config.downloadDirectory || app.getPath("downloads");
    const firstFile = path.join(downloadDir, "report_final____.md");
    const secondFile = path.join(downloadDir, "report_final____ (1).md");

    win.webContents.downloadURL(
      `${config.origin}/files/result?name=${encodeURIComponent('report<final>:"?.md')}&seq=1`
    );
    await waitFor(
      () => fs.existsSync(firstFile) && fs.readFileSync(firstFile, "utf8") === "RESULT-1",
      {
        label: "first sanitized download"
      }
    );

    win.webContents.downloadURL(
      `${config.origin}/files/result?name=${encodeURIComponent('report<final>:"?.md')}&seq=2`
    );
    await waitFor(
      () => fs.existsSync(secondFile) && fs.readFileSync(secondFile, "utf8") === "RESULT-2",
      { label: "second non-overwriting duplicate download" }
    );
    if (fs.readFileSync(firstFile, "utf8") !== "RESULT-1") {
      throw new Error("Duplicate download overwrote the first file.");
    }
    checkpoint("two-downloads-completed");

    win.webContents.downloadURL(`${config.origin}/files/foreign-redirect`);
    await waitFor(
      async () => {
        const state = await (await fetch(`${config.origin}/test-control/state`)).json();
        return state.foreignRequests > 0;
      },
      { label: "controlled foreign-origin download response" }
    );

    if (!(await downloadCenter.show())) throw new Error("Download Center could not open.");
    const panel = await waitFor(
      () => {
        const candidate = getDownloadWindow();
        return candidate && !candidate.isDestroyed() && !candidate.webContents.isLoading()
          ? candidate
          : null;
      },
      { label: "Download Center window load" }
    );

    const panelList = await waitFor(
      async () => {
        const res = await panel.webContents.executeJavaScript(`window.kosmoraDownloads.list()`);
        return res?.ok &&
          Array.isArray(res.entries) &&
          res.entries.length === 2 &&
          res.entries.every((item) => item.status === "completed")
          ? res
          : null;
      },
      { label: "completed items in Download Center" }
    );

    for (const item of panelList.entries) {
      if ("savePath" in item || "scope" in item) {
        throw new Error("Download Center leaked savePath or scope to renderer.");
      }
    }
    if (fs.existsSync(path.join(downloadDir, "evil.txt")))
      throw new Error("Foreign-origin attachment was saved.");
    panel.close();

    writeGuiAcceptanceReport({
      outputPath: config.outputPath,
      tempDir,
      payload: {
        schemaVersion: 1,
        phase: "first-launch",
        ok: true,
        savedOrigin: readSavedOrigin().origin,
        lastPath: preferences.get().lastPath,
        draftSaved: true,
        connectionTrace,
        nativeBrowser,
        nativePdf,
        nativeForma,
        nativeFormaAgent,
        nativeIdentityRedirectDenied: true,
        downloadsCount: panelList.entries.length,
        foreignRedirectBlocked: true,
        downloadedFiles: [path.basename(firstFile), path.basename(secondFile)]
      }
    });
    app.quit();
    return;
  }

  // Phase: "relaunch-and-recovery"
  const win = await waitFor(
    () => {
      const w = getMainWindow();
      return w &&
        !w.isDestroyed() &&
        !w.webContents.isLoading() &&
        w.webContents.getURL() === `${config.origin}${config.workspaceRoute}`
        ? w
        : null;
    },
    { label: "automatic session & route restore on relaunch" }
  );

  const restoredDraft = await win.webContents.executeJavaScript(
    `window.kosmoraDesktopDraft.load(${JSON.stringify(config.draftScope)})`
  );
  checkpoint("relaunch-workspace-ready");
  if (!restoredDraft?.ok || restoredDraft.text !== config.draftText) {
    throw new Error(`Expected Owner A draft across restart, got: ${JSON.stringify(restoredDraft)}`);
  }

  // Trigger second-instance deep link from fixture control endpoint
  await fetch(`${config.origin}/test-control/spawn-second-instance`, { method: "POST" });
  await waitFor(
    () => !win.webContents.isLoading() && win.webContents.getURL() === `${config.origin}/github`,
    { label: "second-instance deep link navigation to /github" }
  );
  await waitFor(() => preferences.get().lastPath === "/github", {
    label: "persisted /github route from deep link"
  });
  checkpoint("second-instance-deep-link");

  // Switch fixture server to offline mode and verify recovery screen preserves origin & route
  await fetch(`${config.origin}/test-control/mode?state=offline`, { method: "POST" });
  await win.loadURL(`${config.origin}/github`).catch(() => {});

  await waitFor(
    () => !win.webContents.isLoading() && win.webContents.getURL().endsWith("/connection.html"),
    { label: "offline recovery screen after server drop" }
  );

  const offlineCheck = await win.webContents.executeJavaScript(
    `(async () => {
      const state = await window.cosmoraDesktop.getConnectionState();
      const badConnect = await window.cosmoraDesktop.connect({ origin: "http://127.0.0.1:1" });
      const afterBad = await window.cosmoraDesktop.getConnectionState();
      return { state, badConnect, afterBad };
    })()`
  );
  if (
    offlineCheck.state.mode !== "offline" ||
    offlineCheck.badConnect.ok !== false ||
    offlineCheck.afterBad.origin !== config.origin ||
    readSavedOrigin().origin !== config.origin
  ) {
    throw new Error(
      `Offline recovery failed to preserve working origin: ${JSON.stringify(offlineCheck)}`
    );
  }

  // Restore server online and retry from connection screen
  await fetch(`${config.origin}/test-control/mode?state=online`, { method: "POST" });
  checkpoint("offline-origin-preserved");
  await win.webContents.executeJavaScript(`void window.cosmoraDesktop.retry(); true`);

  await waitFor(
    () => !win.webContents.isLoading() && win.webContents.getURL() === `${config.origin}/github`,
    { label: "restored /github route after offline retry" }
  );
  checkpoint("offline-recovery-completed");

  // Switch active owner on server to Owner B and verify Owner A's draft is isolated
  await fetch(`${config.origin}/test-control/owner?id=bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb`, {
    method: "POST"
  });
  await win.loadURL(`${config.origin}/github`);
  await waitFor(() => !win.webContents.isLoading(), { label: "Owner B reload" });

  let ownerBDraft = await win.webContents.executeJavaScript(
    `window.kosmoraDesktopDraft.load(${JSON.stringify(config.draftScope)})`
  );
  // A newly observed owner invalidates the previous document binding. A refused
  // first load is correct; a second explicit load binds the newly verified owner.
  if (!ownerBDraft?.ok)
    ownerBDraft = await win.webContents.executeJavaScript(
      `window.kosmoraDesktopDraft.load(${JSON.stringify(config.draftScope)})`
    );
  if (!ownerBDraft?.ok || ownerBDraft.text !== "") {
    throw new Error(`Owner B must not read Owner A draft: ${JSON.stringify(ownerBDraft)}`);
  }

  // Switch back to Owner A and perform explicit hosted /logout
  await fetch(`${config.origin}/test-control/owner?id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`, {
    method: "POST"
  });
  // Use the hosted user navigation path. BrowserWindow.loadURL bypasses
  // Electron's will-navigate event and would not exercise the logout guard.
  await win.webContents.executeJavaScript(
    `window.location.assign(${JSON.stringify(`${config.origin}/logout`)}); true`
  );
  await waitFor(
    () =>
      !win.webContents.isLoading() && win.webContents.getURL().startsWith(`${config.origin}/login`),
    { label: "redirect to /login after explicit /logout" }
  );

  if (preferences.get().lastPath !== "/") {
    throw new Error(
      `Expected lastPath reset to "/" after logout, got ${preferences.get().lastPath}`
    );
  }
  const draftsDir = path.join(app.getPath("userData"), "desktop-text-drafts-v1");
  const remainingDraftFiles = fs.existsSync(draftsDir)
    ? fs.readdirSync(draftsDir).filter((name) => name.endsWith(".json"))
    : [];
  if (remainingDraftFiles.length !== 0) {
    throw new Error(
      `Expected all draft files cleared on logout, found ${remainingDraftFiles.length}`
    );
  }

  writeGuiAcceptanceReport({
    outputPath: config.outputPath,
    tempDir,
    payload: {
      schemaVersion: 1,
      phase: "relaunch-and-recovery",
      ok: true,
      restoredRouteOnRelaunch: config.workspaceRoute,
      restoredDraftAcrossRestart: true,
      secondInstanceDeepLinkRoute: "/github",
      offlineRecoveryPreservedOrigin: config.origin,
      offlineRecoveryRestoredRoute: "/github",
      ownerBIsolationVerified: true,
      logoutClearedDraftsAndRoute: true
    }
  });
  app.quit();
}

module.exports = {
  GUI_ACCEPTANCE_FLAG,
  sanitizeLiveReport,
  observeLiveNavigation,
  isGuiAcceptanceMode,
  assertGuiAcceptanceEnvironment,
  readGuiAcceptanceConfig,
  writeGuiAcceptanceReport,
  runPackagedGuiAcceptance
};
