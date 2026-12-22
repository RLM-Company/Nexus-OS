"use strict";

const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { deliverWorkResult } = require("./work-result.cjs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  app,
  protocol,
  BrowserWindow,
  WebContentsView,
  dialog,
  ipcMain,
  powerMonitor,
  Menu,
  Notification,
  screen,
  session,
  shell,
  Tray,
  safeStorage,
  desktopCapturer,
  globalShortcut,
  utilityProcess,
  net
} = require("electron");
const {
  verifyRuntime: verifyFormaRuntime,
  installRuntime: installFormaRuntime,
  executeModel: executeFormaModel,
  createModelHistory
} = require("./forma-local.cjs");
const { createFormaJournal } = require("./forma-journal.cjs");
const { createFormaChatClient } = require("./forma-chat-client.cjs");
const { runFormaAgent, publicState: formaPublicState } = require("./forma-agent.cjs");
const { createKosworkBrowser } = require("./browser/shell.cjs");
const { createBrowserProfiles } = require("./browser/profiles.cjs");
const { createTaskGate } = require("./browser/policy.cjs");
const { createComputerConsole } = require("./computer-console.cjs");
const { createComputerDriver, createNativeTransport } = require("./computer-driver.cjs");
const { createPreferenceStore, deepLinkFromArgv, restoredBounds } = require("./desktop-state.cjs");
const { createUpdateService } = require("./update-service.cjs");
const { createDraftStore } = require("./draft-store.cjs");
const { createComputerWorkspace } = require("./computer-workspace.cjs");
const { registerDocumentScheme, createPdfReaderHost } = require("./document-reader/host.cjs");
registerDocumentScheme(protocol);
const pdfReader = createPdfReaderHost({ BrowserWindow, session });
const { createComputerHistory } = require("./computer-history.cjs");
const { createComputerSessionRecovery } = require("./computer-session-recovery.cjs");
const { fetchElectronOwner } = require("./owner-session.cjs");
const { createDraftSessionGate } = require("./draft-session-gate.cjs");
const { createDownloadCenter } = require("./download-center.cjs");
const { createVaultConsole } = require("./vault-console.cjs");
const { createLocalVault } = require("./local-vault.cjs");
const { clearBrowserSessionData } = require("./session-cleanup.cjs");
const { buildDiagnostics, formatDiagnosticsText } = require("./diagnostics.cjs");
const { createVaultWorkspace } = require("./vault-workspace.cjs");
const { safeWorkspaceRoute, isLoginOrLogout, isExplicitLogout } = require("./desktop-recovery.cjs");
const { evaluateProfile } = require("./profile-environment.cjs");
const updateTrust = require("./update-trust.json");
const { createSmokePayload, isSmokeMode, writeSmokeMarker } = require("./smoke-mode.cjs");
const {
  isGuiAcceptanceMode,
  assertGuiAcceptanceEnvironment,
  runPackagedGuiAcceptance
} = require("./gui-acceptance.cjs");
const {
  DEFAULT_SERVER_ORIGIN,
  readConnectionOrigin,
  loadServerDocument,
  connectionViewState,
  createLatestAttemptGate,
  isAllowedDownload,
  isAllowedRemoteNavigation,
  isSafeExternalUrl,
  nextAvailableDownloadPath,
  normalizeServerOrigin,
  probeServer,
  classifyConnectionError
} = require("./connection-policy.cjs");

const SESSION_PARTITION = "persist:cosmora";
const CONNECTION_FILE = "connection.json";
let observeSmokeConnection;
const guiAcceptanceMode = isGuiAcceptanceMode(process.argv);
if (guiAcceptanceMode) assertGuiAcceptanceEnvironment({ isPackaged: app.isPackaged });

// Keep the existing profile and Chromium partition across the product rename.
// A profile that the packaged environment or the OS refuses is degraded, never
// silent: the window still opens and explains the situation (see profile-environment).
const baseAppDataDirectory = app.getPath("appData");
const nominalProfileDirectory = path.join(baseAppDataDirectory, "cosmora-windows-desktop");
const startupProfile = evaluateProfile(nominalProfileDirectory);
const profileDirectory = startupProfile.ok
  ? nominalProfileDirectory
  : // Degraded transient workspace so the recovery screen itself can paint.
    fs.mkdtempSync(path.join(app.getPath("temporary"), "cosmora-profile-"));
const startupFaults = [];
if (startupProfile.ok) {
  fs.mkdirSync(profileDirectory, { recursive: true });
  app.setPath("userData", profileDirectory);
  app.setPath("sessionData", profileDirectory);
  app.setName("Kosmora");
  if (startupProfile.redirected) startupFaults.push(startupProfile.reason);
} else {
  app.setPath("userData", profileDirectory);
  app.setPath("sessionData", profileDirectory);
  app.setName("Kosmora");
  startupFaults.push(startupProfile.reason);
}

const preferences = createPreferenceStore(profileDirectory);
const localTextCodec = {
  seal(text) {
    if (process.platform !== "win32" || !safeStorage.isEncryptionAvailable())
      throw new Error("Защищённое сохранение Windows сейчас недоступно.");
    return safeStorage.encryptString(text).toString("base64");
  },
  open(sealed) {
    if (
      process.platform !== "win32" ||
      !safeStorage.isEncryptionAvailable() ||
      typeof sealed !== "string" ||
      !/^[a-zA-Z0-9+/]+=*$/.test(sealed)
    )
      throw new Error("Не удалось открыть защищённый черновик.");
    return safeStorage.decryptString(Buffer.from(sealed, "base64"));
  }
};
const textDrafts = createDraftStore(profileDirectory, { codec: localTextCodec });
const formaRuntimeRoot = path.join(
  baseAppDataDirectory,
  "Kosmora",
  "tools",
  "forma-0.4.5",
  "node_modules",
  "forma-3d"
);
const formaHistory = createModelHistory({
  directory: path.join(profileDirectory, "forma-models"),
  ...localTextCodec
});
const formaJobs = new Map();
const formaJournal = createFormaJournal({
  directory: path.join(profileDirectory, "forma-agent"),
  ...localTextCodec
});
let formaInstallation = null;
const computerHistory = createComputerHistory(profileDirectory, { codec: localTextCodec });
const computerSessionRecovery = createComputerSessionRecovery(profileDirectory, {
  codec: localTextCodec
});
const workCycleHistory = createComputerHistory(profileDirectory, {
  codec: localTextCodec,
  namespace: "work"
});
const computerWorkspace = createComputerWorkspace({
  pdfReader,
  userDataPath: profileDirectory,
  codec: localTextCodec,
  pickDirectory: async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Выберите рабочую папку Koswork",
      properties: ["openDirectory", "dontAddToRecent"]
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }
});
const activeDownloads = new Map();
const draftSessionGate = createDraftSessionGate();
let ownerCache = null;
let identityEpoch = 0;
let connectivityProbeInFlight = false;
let deferredRoute = null;
let connectivityTimer = null;
let loginRouteInProgress = false;
let mainWindow = null;
let tray = null;
let saveWindowTimer = null;
let pendingDeepLink = deepLinkFromArgv(process.argv);
let updates = null;
let currentOrigin = null;
let connectionMessage = startupFaults.length ? startupFaults.join(" ") : "";
let restoringInitialPage = false;
let isQuitting = false;
let downloadPolicyInstalled = false;
const connectionAttemptGate = createLatestAttemptGate();
// Stages of the current connection attempt. Cancellation is offered while the
// health check is still running; once the origin switch starts mutating local
// data, superseding it would leave inconsistent state, so it runs to completion.
let connectionAttemptPhase = "idle";

const smokeMode = isSmokeMode(process.argv);
const gotSingleInstanceLock = smokeMode ? true : app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}
// Recovery writes must never run in a second instance or the installer smoke process.
const downloadCenter =
  gotSingleInstanceLock && !smokeMode
    ? createDownloadCenter({
        BrowserWindow,
        ipcMain,
        shell,
        dialog,
        profileDirectory,
        activeDownloads,
        getOrigin: () => currentOrigin,
        getIdentityEpoch: () => identityEpoch,
        verifiedOwner,
        getMainWindow: () => mainWindow,
        onChange: createMenu
      })
    : null;

function tryCreateVaultConsole() {
  try {
    return createVaultConsole({
      profileDirectory,
      codec: localTextCodec,
      getEpoch: () => identityEpoch,
      getMainWindow: () => mainWindow,
      getSession: () => session.fromPartition(SESSION_PARTITION, { cache: true }),
      identity: async () => {
        const owner = await verifiedOwner({ allowCachedWrite: true });
        return owner && currentOrigin ? { owner, origin: currentOrigin } : null;
      }
    });
  } catch (cause) {
    startupFaults.push(
      `Локальное хранилище (окно) недоступно: ${cause instanceof Error ? cause.message : String(cause)}.`
    );
    return null;
  }
}

const vaultConsole =
  gotSingleInstanceLock && !smokeMode && !guiAcceptanceMode ? tryCreateVaultConsole() : null;
const taskGate = createTaskGate();
const nativeTransport = createNativeTransport();
const browserWorkspace = createComputerWorkspace({
  pdfReader,
  userDataPath: profileDirectory,
  codec: localTextCodec,
  scopeNamespace: "browser",
  pickDirectory: async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Рабочая папка браузера Koswork",
      properties: ["openDirectory", "dontAddToRecent"]
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }
});
const managedBrowserProfiles = createBrowserProfiles({ userData: profileDirectory, session });
const kosworkBrowser =
  gotSingleInstanceLock && !smokeMode && !guiAcceptanceMode
    ? createKosworkBrowser({
        BrowserWindow,
        WebContentsView,
        Menu,
        ipcMain,
        dialog,
        globalShortcut,
        taskGate,
        history: computerHistory,
        sessionRecovery: computerSessionRecovery,
        workspace: browserWorkspace,
        profiles: managedBrowserProfiles,
        identity: async () => {
          const owner = await verifiedOwner();
          return owner && currentOrigin ? { owner, origin: currentOrigin } : null;
        },
        getSession: () => session.fromPartition(SESSION_PARTITION, { cache: true })
      })
    : null;
const workCycleBaseWorkspace = createComputerWorkspace({
  pdfReader,
  userDataPath: profileDirectory,
  codec: localTextCodec,
  scopeNamespace: "work-cycle",
  pickDirectory: async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Рабочая папка задачи Koswork",
      properties: ["openDirectory", "dontAddToRecent"]
    });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  }
});
const workCycleWorkspace = createVaultWorkspace({
  base: workCycleBaseWorkspace,
  // If the profile rejects the local vault, the work cycle still runs with the
  // ordinary workspace; vault operations fail loudly instead of quietly.
  vault: (() => {
    try {
      return createLocalVault({ userDataPath: profileDirectory, codec: localTextCodec });
    } catch (cause) {
      startupFaults.push(
        `Локальное хранилище Koswork недоступно: ${cause instanceof Error ? cause.message : String(cause)}.`
      );
      return new Proxy(
        {},
        {
          get: () => () => {
            throw Error("VAULT_PROFILE_UNAVAILABLE");
          }
        }
      );
    }
  })()
});
const kosworkWorkCycle =
  gotSingleInstanceLock && !smokeMode && !guiAcceptanceMode
    ? createKosworkBrowser({
        BrowserWindow,
        WebContentsView,
        Menu,
        ipcMain,
        dialog,
        globalShortcut,
        taskGate,
        executionMode: "work",
        history: workCycleHistory,
        sessionRecovery: computerSessionRecovery,
        workspace: workCycleWorkspace,
        profiles: managedBrowserProfiles,
        createComputer: () =>
          createComputerDriver({ desktopCapturer, screen, shell, transport: nativeTransport }),
        identity: async () => {
          const owner = await verifiedOwner();
          return owner && currentOrigin ? { owner, origin: currentOrigin } : null;
        },
        getSession: () => session.fromPartition(SESSION_PARTITION, { cache: true })
      })
    : null;
const computerConsole =
  gotSingleInstanceLock && !smokeMode && !guiAcceptanceMode
    ? createComputerConsole({
        BrowserWindow,
        ipcMain,
        dialog,
        desktopCapturer,
        screen,
        shell,
        nativeTransport,
        globalShortcut,
        history: computerHistory,
        sessionRecovery: computerSessionRecovery,
        workspace: computerWorkspace,
        taskGate,
        openBrowser: () => kosworkBrowser?.show(),
        identity: async () => {
          const owner = await verifiedOwner();
          return owner && currentOrigin ? { owner, origin: currentOrigin } : null;
        },
        getSession: () => session.fromPartition(SESSION_PARTITION, { cache: true })
      })
    : null;
app.on("before-quit", () => {
  stopWake();
  computerConsole?.stop();
  kosworkBrowser?.stop();
  kosworkWorkCycle?.stop();
});

function connectionPath() {
  return path.join(app.getPath("userData"), CONNECTION_FILE);
}

function readSavedOrigin() {
  return readConnectionOrigin(() => fs.readFileSync(connectionPath(), "utf8"));
}

function saveOrigin(origin) {
  const target = connectionPath();
  const temporary = target + ".tmp";
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(temporary, JSON.stringify({ origin }, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600
  });
  fs.renameSync(temporary, target);
}

function saveWindowState() {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    mainWindow.isMinimized() ||
    mainWindow.isFullScreen()
  )
    return;
  try {
    preferences.update({
      bounds: mainWindow.isMaximized() ? mainWindow.getNormalBounds() : mainWindow.getBounds(),
      maximized: mainWindow.isMaximized()
    });
  } catch {
    /* never block a window close because of profile I/O */
  }
}

function deferWindowState() {
  clearTimeout(saveWindowTimer);
  saveWindowTimer = setTimeout(saveWindowState, 350);
}

function persistRoute(url) {
  if (
    restoringInitialPage ||
    loginRouteInProgress ||
    !currentOrigin ||
    !isAllowedRemoteNavigation(url, currentOrigin)
  )
    return;
  try {
    const parsed = new URL(url);
    const route = safeWorkspaceRoute(parsed.pathname + parsed.search);
    if (route === "/" && deferredRoute && deferredRoute !== "/") return;
    if (route && !parsed.hash && route !== preferences.get().lastPath) {
      preferences.update({ lastPath: route });
    }
  } catch {
    /* ignore invalid/temporary navigation */
  }
}

function revealWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function openRoute(route) {
  const safe = safeWorkspaceRoute(route);
  if (!safe || !currentOrigin || !mainWindow || mainWindow.isDestroyed()) return false;
  if (
    mainWindow.webContents.getURL() === localConnectionUrl() ||
    isLoginOrLogout(mainWindow.webContents.getURL(), currentOrigin)
  ) {
    deferredRoute = safe;
    return false;
  }
  if (!(await verifiedOwner())) {
    deferredRoute = safe;
    return false;
  }
  await mainWindow.loadURL(currentOrigin + safe);
  return true;
}

const voiceRuntime = require("./voice-wake.cjs");
let wakeAttempt = 0;
let dialogAttempt = 0;
function endVoiceDialog() {
  dialogAttempt++;
  voiceDialog.close();
}
function foregroundVoice() {
  return (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized() &&
    mainWindow.isFocused()
  );
}
const voiceDialog = require("./voice-dialog.cjs").createDialog({
  notify(event) {
    if (
      isQuitting ||
      !mainWindow ||
      mainWindow.isDestroyed() ||
      mainWindow.webContents.isDestroyed()
    )
      return;
    if (voiceDialog.active() && !foregroundVoice()) return endVoiceDialog();
    mainWindow.webContents.send("kosmora:voice-dialog-event", event);
  }
});
ipcMain.handle("kosmora:voice-dialog", async (event, action) => {
  if (!isTrustedRemoteEvent(event)) return false;
  if (action === "close") {
    endVoiceDialog();
    return true;
  }
  if (!foregroundVoice() || wake.active()) return false;
  if (action !== "start") return voiceDialog.mode(action);
  if (voiceDialog.active() || !voiceRuntime.runtime()) return false;
  const id = ++dialogAttempt;
  const result = await dialog.showMessageBox(mainWindow, {
    type: "question",
    title: "Голосовой разговор",
    buttons: ["Отмена", "Начать разговор"],
    defaultId: 0,
    cancelId: 0,
    message: "Разрешить диалог через микрофон на 15 минут?",
    detail:
      "Речь распознаётся на ПК. Обычные фразы автоматически отправляются в текущий чат и могут расходовать токены. При озвучивании доступны только команды прерывания. При потере фокуса разговор завершится."
  });
  if (
    result.response !== 1 ||
    id !== dialogAttempt ||
    !isTrustedRemoteEvent(event) ||
    !foregroundVoice() ||
    wake.active()
  )
    return false;
  return voiceDialog.start();
});
const wake = voiceRuntime.createWake({
  notify(status) {
    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(wake.active() ? "Kosmora · Микрофон включён" : "Kosmora");
      if (!isQuitting && preferences.get().trayEnabled) refreshTray();
    }
    if (
      !isQuitting &&
      mainWindow &&
      !mainWindow.isDestroyed() &&
      !mainWindow.webContents.isDestroyed()
    ) {
      if (!["ready", "off", "timeout", "error"].includes(status)) revealWindow();
      mainWindow.webContents.send("kosmora:wake-status", status);
    }
  }
});
function stopWake() {
  endVoiceDialog();
  wakeAttempt++;
  wake.stop();
}
ipcMain.handle("kosmora:wake", async (event, name) => {
  if (!isTrustedRemoteEvent(event)) return "unavailable";
  if (name === null) {
    wakeAttempt++;
    wake.stop();
    return "off";
  }
  if (
    voiceDialog.active() ||
    !voiceRuntime.valid(name) ||
    !voiceRuntime.runtime() ||
    !tray ||
    wake.active() ||
    !mainWindow.isFocused()
  )
    return "unavailable";
  const id = ++wakeAttempt;
  const result = await dialog.showMessageBox(mainWindow, {
    type: "question",
    title: "Микрофон Kosmora",
    buttons: ["Отмена", "Включить"],
    defaultId: 0,
    cancelId: 0,
    message: "Ждать обращения «" + name + "» в том числе в свёрнутом окне?",
    detail:
      "Локальное распознавание на этом ПК до одной команды или 30 минут. После имени ожидает команду до 8 секунд. Звук не сохраняется. Остановить можно через значок Kosmora в трее."
  });
  if (
    result.response !== 1 ||
    voiceDialog.active() ||
    id !== wakeAttempt ||
    !tray ||
    !isTrustedRemoteEvent(event)
  )
    return "off";
  return wake.start(name) ? "starting" : "unavailable";
});
function refreshTray() {
  if (!preferences.get().trayEnabled) {
    stopWake();
    if (tray) {
      tray.destroy();
      tray = null;
    }
    return;
  }
  if (!tray) {
    tray = new Tray(path.join(__dirname, "build", "icon.ico"));
    tray.setToolTip("Kosmora");
    tray.on("double-click", revealWindow);
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Открыть Kosmora", click: revealWindow },
      ...(wake.active() ? [{ label: "Выключить микрофон", click: stopWake }] : []),
      {
        label: "Выход",
        click: () => {
          isQuitting = true;
          app.quit();
        }
      }
    ])
  );
}

function notifyUpdate(version) {
  if (!preferences.get().notifyUpdates || !Notification.isSupported()) return;
  new Notification({
    title: "Kosmora",
    body: `Доступна проверенная версия ${version}. Установка только вручную.`
  }).show();
}

async function checkUpdates({ interactive = false } = {}) {
  if (!updates) return;
  try {
    const result = await updates.check();
    if (result.status === "available") {
      if (interactive) {
        const choice = await dialog.showMessageBox(mainWindow, {
          type: "info",
          title: "Обновление Kosmora",
          message: `Версия ${result.version} имеет действительную подпись манифеста.`,
          detail:
            "Установщик будет только скачан и проверен по SHA-256. Автоматического запуска или установки нет. Windows Authenticode этим не подтверждается.",
          buttons: ["Скачать и проверить", "Отмена"],
          cancelId: 1,
          defaultId: 1,
          noLink: true
        });
        if (choice.response === 0) {
          const staged = await updates.stage();
          await dialog.showMessageBox(mainWindow, {
            type: "info",
            title: "Kosmora",
            message: `Версия ${staged.version} сохранена.`,
            detail:
              "Файл проверен по подписанному SHA-256. Перед установкой вручную проверьте издателя в Windows. Текущая версия остаётся установленной."
          });
          shell.showItemInFolder(staged.file);
        }
      } else notifyUpdate(result.version);
    } else if (interactive) {
      await dialog.showMessageBox(mainWindow, {
        type: "info",
        title: "Обновления Kosmora",
        message:
          result.status === "current"
            ? "Установлена актуальная версия."
            : result.message || "Обновления недоступны."
      });
    }
  } catch (error) {
    if (interactive)
      await dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: "Обновление не подтверждено",
        message: error instanceof Error ? error.message : "Проверка обновления не удалась."
      });
  }
}

async function showRollbackCandidate() {
  try {
    const candidate = await updates.previousVerified();
    if (!candidate) {
      await dialog.showMessageBox(mainWindow, {
        type: "info",
        title: "Откат Kosmora",
        message: "Ранее проверенного установщика старой версии нет.",
        detail: "Первоначальный установщик 0.10.0 автоматически не архивировался."
      });
      return;
    }
    await dialog.showMessageBox(mainWindow, {
      type: "info",
      title: "Откат Kosmora",
      message: `Найдена проверенная версия ${candidate.version}.`,
      detail:
        "Автоматического отката нет. Переустановка выполняется владельцем вручную после проверки подписи Windows."
    });
    shell.showItemInFolder(candidate.file);
  } catch {
    await dialog.showMessageBox(mainWindow, {
      type: "warning",
      message: "Не удалось проверить предыдущий установщик."
    });
  }
}

function localConnectionUrl() {
  return pathToFileURL(path.join(__dirname, "connection.html")).toString();
}

function isTrustedConnectionEvent(event) {
  return Boolean(event?.senderFrame && event.senderFrame.url === localConnectionUrl());
}

async function showConnection(message = "") {
  connectionMessage = message;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.getURL() !== localConnectionUrl()) {
    await mainWindow.loadURL(localConnectionUrl());
  } else {
    mainWindow.webContents.send("cosmora:connection-state-changed");
  }
}

async function openOrigin(origin, { persist = false } = {}) {
  const generation = connectionAttemptGate.begin();
  connectionAttemptPhase = "probe";
  const browserSession = session.fromPartition(SESSION_PARTITION, { cache: true });
  try {
    const observe = observeSmokeConnection;
    const probe = await probeServer(browserSession, origin, { observe });
    if (!connectionAttemptGate.isCurrent(generation)) {
      return { ok: false, stale: true, message: "Эта попытка подключения уже заменена новой." };
    }
    if (!probe.ok) {
      await showConnection(probe.message);
      return probe;
    }

    const previousOrigin = currentOrigin;
    if (persist && previousOrigin && previousOrigin !== origin) {
      // Switching origins is an explicit trust-boundary change, not a page navigation.
      // From here cancellation is refused: the switch is committed to completion.
      connectionAttemptPhase = "commit";
      identityEpoch++;
      computerConsole?.invalidate();
      kosworkWorkCycle?.invalidate();
      kosworkBrowser?.invalidate();
      draftSessionGate.reset();
      vaultConsole?.invalidate();
      downloadCenter.invalidate({ forget: true, origin: previousOrigin, owner: ownerCache?.owner });
      ownerCache = null;
      deferredRoute = null;
      pendingDeepLink = null;
      for (const item of activeDownloads.values()) item.cancel();
      try {
        textDrafts.clearAll();
        formaHistory.clearAll();
        formaJournal.clearAll();
        workCycleHistory.clearAll();
        computerHistory.clearAll();
        computerSessionRecovery.clearAll();
        computerWorkspace.forget();
        await kosworkWorkCycle?.forget();
        await kosworkBrowser?.forget();
        await clearBrowserSessionData(() => browserSession);
      } catch {
        await showConnection(
          "Смена сервера отменена: невозможно очистить локальные данные предыдущего сервера."
        );
        return { ok: false, message: "Не удалось очистить локальные данные при смене сервера." };
      }
      if (!connectionAttemptGate.isCurrent(generation)) return { ok: false, stale: true };
    }
    const requestedRoute =
      previousOrigin && previousOrigin !== origin
        ? "/"
        : pendingDeepLink ||
          deferredRoute ||
          (preferences.get().restorePage ? preferences.get().lastPath : "/");
    if (requestedRoute !== "/") deferredRoute = requestedRoute;
    currentOrigin = origin;
    observe?.("origin-selected");
    connectionAttemptPhase = "load";
    restoringInitialPage = true;
    try {
      observe?.("navigation-started");
      const document = await loadServerDocument(mainWindow, origin);
      if (!connectionAttemptGate.isCurrent(generation)) {
        return { ok: false, stale: true, message: "Эта попытка подключения уже заменена новой." };
      }
      if (!document.ok) {
        const status = document.httpStatus;
        const detail = Number.isInteger(status) && status > 0 ? `: HTTP ${status}` : "";
        const message = `Страница Kosmora не открылась${detail}. Повторите попытку.`;
        currentOrigin = previousOrigin;
        await showConnection(message);
        return { ok: false, message };
      }
      observe?.("navigation-loaded");
      if (persist) {
        saveOrigin(origin);
        if (previousOrigin !== origin) {
          preferences.update({ lastPath: "/" });
          deferredRoute = null;
          ownerCache = null;
        }
      }
      connectionMessage = "";
      pendingDeepLink = null;
      if (requestedRoute !== "/") {
        deferredRoute = requestedRoute;
        restoringInitialPage = false;
        void restoreAfterAuthentication();
      }
      if (persist) observe?.("origin-persisted");
      return { ok: true };
    } catch (cause) {
      observe?.("navigation-failed", { code: classifyConnectionError(cause) });
      if (connectionAttemptGate.isCurrent(generation)) {
        currentOrigin = previousOrigin;
        if (requestedRoute !== "/") deferredRoute = requestedRoute;
        await showConnection(
          "Сервер доступен, но интерфейс Kosmora не открылся. Повторите попытку."
        );
      }
      return { ok: false, message: "Сервер доступен, но интерфейс Kosmora не открылся." };
    }
  } finally {
    if (connectionAttemptGate.isCurrent(generation)) {
      restoringInitialPage = false;
      connectionAttemptPhase = "idle";
    }
    connectionAttemptGate.finish(generation);
    // Every terminal outcome publishes fresh state so the connection page can
    // never keep a busy latch after the attempt has ended.
    try {
      if (!connectionAttemptGate.isInFlight() && mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send("cosmora:connection-state-changed");
    } catch {
      /* the window may already be closing; the next render will re-read state */
    }
  }
}

async function verifiedOwner({ allowCachedWrite = false } = {}) {
  const origin = currentOrigin;
  const epoch = identityEpoch;
  if (!origin) return null;
  const browserSession = session.fromPartition(SESSION_PARTITION, { cache: true });
  const result = await fetchElectronOwner(browserSession, origin);
  if (origin !== currentOrigin || epoch !== identityEpoch) return null;
  if (result.state === "verified") {
    if (ownerCache?.origin === origin && ownerCache.owner !== result.owner) {
      identityEpoch++;
      computerConsole?.invalidate();
      kosworkWorkCycle?.invalidate();
      kosworkBrowser?.invalidate();
      draftSessionGate.reset();
      vaultConsole?.invalidate();
      downloadCenter.invalidate();
      for (const item of activeDownloads.values()) item.cancel();
    }
    ownerCache = {
      owner: result.owner,
      origin,
      expires: Math.min(Date.now() + 12 * 3600_000, result.expiresAt)
    };
    return result.owner;
  }
  if (result.state === "denied") {
    if (ownerCache?.origin === origin) {
      identityEpoch++;
      computerConsole?.invalidate();
      kosworkWorkCycle?.invalidate();
      kosworkBrowser?.invalidate();
      draftSessionGate.reset();
      vaultConsole?.invalidate();
      downloadCenter.invalidate();
      for (const item of activeDownloads.values()) item.cancel();
    }
    ownerCache = null; // A real 401/403/redirect/new identity is never an offline signal.
    return null;
  }
  // Offline edits remain bound to the last server-confirmed owner IN THIS PROCESS.
  // A new app process/relogin must prove identity again before loading any draft.
  return allowCachedWrite && ownerCache?.origin === origin && ownerCache.expires > Date.now()
    ? ownerCache.owner
    : null;
}

async function restoreAfterAuthentication() {
  if (
    restoringInitialPage ||
    loginRouteInProgress ||
    !deferredRoute ||
    !mainWindow ||
    mainWindow.isDestroyed() ||
    !currentOrigin
  )
    return;
  if (isLoginOrLogout(mainWindow.webContents.getURL(), currentOrigin)) return;
  loginRouteInProgress = true;
  const route = deferredRoute;
  try {
    if (!(await verifiedOwner())) return; // never reveal private routes before server-side authorization
    if (!route || deferredRoute !== route) return;
    if (mainWindow.webContents.getURL() !== currentOrigin + route) {
      if (!(await openRoute(route))) return;
    }
    if (deferredRoute === route) {
      deferredRoute = null;
      if (preferences.get().lastPath !== route) preferences.update({ lastPath: route });
    }
  } catch {
    /* An explicit retry or later login navigation can resume. */
  } finally {
    loginRouteInProgress = false;
  }
}

function isTrustedRemoteEvent(event) {
  return Boolean(
    mainWindow &&
    !mainWindow.isDestroyed() &&
    event?.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame &&
    isAllowedRemoteNavigation(event.senderFrame.url, currentOrigin) &&
    !isLoginOrLogout(event.senderFrame.url, currentOrigin)
  );
}

async function nativeLogout() {
  const choice = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Выйти из Kosmora",
    message:
      "Выйти из аккаунта и удалить локальные текстовые черновики, историю задач ПК и локальные резервные копии Koswork?",
    detail:
      "Серверные чаты и файлы не удаляются. Выбранная папка локального хранилища и её копии сохранятся. Сеанс приложения и входы на сайты в браузере Koswork на этом компьютере будут завершены.",
    buttons: ["Выйти и очистить", "Отмена"],
    defaultId: 1,
    cancelId: 1,
    noLink: true
  });
  if (choice.response !== 0) return;
  // Fence pending asynchronous saves before removing user data.
  identityEpoch++;
  computerConsole?.invalidate();
  kosworkWorkCycle?.invalidate();
  kosworkBrowser?.invalidate();
  draftSessionGate.reset();
  vaultConsole?.invalidate();
  downloadCenter.invalidate({ forget: true, origin: currentOrigin, owner: ownerCache?.owner });
  ownerCache = null;
  // The user explicitly authorized clearing drafts and locally remembered login.
  try {
    textDrafts.clearAll();
    formaHistory.clearAll();
    formaJournal.clearAll();
    workCycleHistory.clearAll();
    computerHistory.clearAll();
    computerSessionRecovery.clearAll();
    computerWorkspace.forget();
    await kosworkWorkCycle?.forget();
    await kosworkBrowser?.forget();
  } catch {
    await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Не удалось очистить черновики",
      message: "Проверьте права доступа к профилю Windows и повторите выход."
    });
    return;
  }
  ownerCache = null;
  deferredRoute = null;
  pendingDeepLink = null;
  for (const item of activeDownloads.values()) item.cancel();
  preferences.update({ lastPath: "/" });
  const browserSession = session.fromPartition(SESSION_PARTITION, { cache: true });
  try {
    await clearBrowserSessionData(() => browserSession);
    if (currentOrigin && mainWindow && !mainWindow.isDestroyed())
      await mainWindow.loadURL(currentOrigin + "/login");
  } catch {
    await showConnection(
      "Не удалось полностью завершить браузерный сеанс. Проверьте подключение и повторите выход."
    );
  }
}

async function showProfileStatus() {
  const status = evaluateProfile(app.getPath("userData"));
  status.faults = startupFaults.filter((fault) => fault !== status.reason);
  // The dialog shows environment and session facts only: no owner identifier,
  // cookies, file names or download paths ever enter the diagnostics text.
  const diagnostics = buildDiagnostics({
    app: {
      version: app.getVersion(),
      electron: process.versions.electron ?? null,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged === true,
      hasSingleInstanceLock: gotSingleInstanceLock,
      secureStorage: process.platform === "win32" && safeStorage.isEncryptionAvailable()
    },
    profile: status,
    faults: status.faults,
    origin: currentOrigin,
    ownerVerified: Boolean(
      ownerCache?.owner && ownerCache.origin === currentOrigin && Date.now() < ownerCache.expires
    ),
    identityEpoch,
    downloads: { active: activeDownloads.size },
    updates: { pinnedKey: typeof updateTrust.publicKeyPem === "string" }
  });
  await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: "Состояние локального профиля Kosmora",
    message:
      status.ok && status.faults.length
        ? "Профиль работает с ограничениями."
        : status.ok
          ? "Профиль работает."
          : "Профиль работает с ограничениями.",
    detail: formatDiagnosticsText(diagnostics)
  });
}

async function showGettingStarted() {
  await dialog.showMessageBox(mainWindow, {
    type: "info",
    title: "Начало работы с Kosmora",
    message: "Установить → Открыть → Сервер → Вход → Инструменты.",
    detail:
      "1. Установка: запустите проверенный Kosmora-Setup.exe и проверьте издателя Windows. Ярлыки создаются в «Пуск» и на рабочем столе.\n" +
      "2. Открыть: запустите «Kosmora» через ярлык или меню «Пуск»; окно открывается всегда, даже если сервер недоступен.\n" +
      `3. Сервер: укажите HTTPS-адрес сервера Kosmora (например, ${DEFAULT_SERVER_ORIGIN}) и нажмите «Открыть Kosmora». Проверку можно отменить кнопкой «Отмена»; сохранённый адрес не меняется, пока новый не проверен.\n` +
      "4. Вход: открывается обычная страница входа Kosmora в окне приложения. Вводите данные только там; оболочка Windows пароли не обрабатывает и не хранит.\n" +
      "5. Инструменты: локальное хранилище («Koswork → Локальное хранилище…»), браузер Koswork и управление компьютером включаются отдельным подтверждением для каждой задачи. Остановка задачи: Ctrl+Alt+Shift+K или «Koswork → Остановить управление».\n" +
      "Диагностика состояния профиля и хранилищ: «Kosmora → Состояние локального профиля…».",
    noLink: true
  });
}

function startConnectivityMonitor() {
  clearInterval(connectivityTimer);
  connectivityTimer = setInterval(async () => {
    if (
      !mainWindow ||
      mainWindow.isDestroyed() ||
      !currentOrigin ||
      mainWindow.webContents.getURL() === localConnectionUrl() ||
      connectionAttemptGate.isInFlight() ||
      connectivityProbeInFlight
    )
      return;
    connectivityProbeInFlight = true;
    const origin = currentOrigin;
    const epoch = identityEpoch;
    let probe;
    try {
      probe = await probeServer(session.fromPartition(SESSION_PARTITION, { cache: true }), origin);
    } finally {
      connectivityProbeInFlight = false;
    }
    if (
      !probe.ok &&
      origin === currentOrigin &&
      epoch === identityEpoch &&
      mainWindow &&
      !mainWindow.isDestroyed()
    ) {
      if (isAllowedRemoteNavigation(mainWindow.webContents.getURL(), currentOrigin)) {
        deferredRoute =
          safeWorkspaceRoute(
            new URL(mainWindow.webContents.getURL()).pathname +
              new URL(mainWindow.webContents.getURL()).search
          ) || preferences.get().lastPath;
        void showConnection(
          `${probe.message} Черновики остаются локально. Отправка сообщений автоматически не повторится.`
        );
      }
    }
  }, 30000);
  connectivityTimer.unref?.();
}

function warnSessionResidueAfterLogout() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  void dialog.showMessageBox(mainWindow, {
    type: "warning",
    title: "Сеанс очищен не полностью",
    message:
      "Не удалось очистить локальные остатки браузерного сеанса при выходе. Выйдите через меню «Выйти и удалить локальные данные…» и повторите вход."
  });
}

function clearDraftsForHostedLogout(url, { alsoClearSession = false } = {}) {
  if (!isExplicitLogout(url, currentOrigin)) return true;
  // A first-party /logout navigation is an explicit exit, including when
  // a hosted page handles it without using the native menu.
  identityEpoch++;
  computerConsole?.invalidate();
  kosworkWorkCycle?.invalidate();
  kosworkBrowser?.invalidate();
  draftSessionGate.reset();
  vaultConsole?.invalidate();
  downloadCenter.invalidate({ forget: true, origin: currentOrigin, owner: ownerCache?.owner });
  ownerCache = null;
  deferredRoute = null;
  pendingDeepLink = null;
  try {
    textDrafts.clearAll();
    formaHistory.clearAll();
    formaJournal.clearAll();
    workCycleHistory.clearAll();
    computerHistory.clearAll();
    computerSessionRecovery.clearAll();
    computerWorkspace.forget();
    void kosworkWorkCycle?.forget().catch(() => {});
    void kosworkBrowser?.forget().catch(() => {});
    preferences.update({ lastPath: "/" });
    // Timing matters: the storage wipe must never run at will-navigate, where it
    // could delete the session cookie before the server's own /logout request
    // completes. Callers pass alsoClearSession only after navigation committed
    // (did-navigate paths), so hosted logout reaches the same residue cleanup as
    // the native menu exit.
    if (alsoClearSession)
      void clearBrowserSessionData(() =>
        session.fromPartition(SESSION_PARTITION, { cache: true })
      ).catch(warnSessionResidueAfterLogout);
    return true;
  } catch {
    void dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Очистка черновиков не удалась",
      message:
        "Не удалось удалить локальные черновики или историю задач ПК при выходе. Проверьте доступ к профилю Windows."
    });
    return false;
  }
}

function installNavigationGuards(window) {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedRemoteNavigation(url, currentOrigin)) {
      void window.loadURL(url);
    } else if (
      isSafeExternalUrl(url) &&
      (url.startsWith("https://") || url.startsWith("mailto:"))
    ) {
      void dialog
        .showMessageBox(window, {
          type: "question",
          title: "Внешняя ссылка",
          message: "Открыть внешний сайт вне Kosmora?",
          detail: url.slice(0, 320),
          buttons: ["Открыть", "Отмена"],
          defaultId: 1,
          cancelId: 1
        })
        .then((decision) => {
          if (decision.response === 0) void shell.openExternal(url);
        });
    }
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (isExplicitLogout(url, currentOrigin) && !clearDraftsForHostedLogout(url)) {
      event.preventDefault();
      return;
    }
    if (url === localConnectionUrl() || isAllowedRemoteNavigation(url, currentOrigin)) return;
    event.preventDefault();
    // Foreign origins and file:/data:/custom protocols never navigate the Electron window.
  });

  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.webContents.on("did-navigate", (_event, url) => {
    draftSessionGate.reset(); // Full document navigation, not SPA history changes.
    persistRoute(url);
    if (isLoginOrLogout(url, currentOrigin)) {
      vaultConsole?.invalidate();
      downloadCenter.invalidate();
      ownerCache = null;
      identityEpoch++;
      computerConsole?.invalidate();
      kosworkWorkCycle?.invalidate();
      kosworkBrowser?.invalidate();
      draftSessionGate.reset();
      // The /logout navigation landed, so the server response already cleared its
      // session cookie: now the local residue can reach the menu-exit parity safely.
      if (isExplicitLogout(url, currentOrigin))
        void clearBrowserSessionData(() =>
          session.fromPartition(SESSION_PARTITION, { cache: true })
        ).catch(warnSessionResidueAfterLogout);
    } else void restoreAfterAuthentication();
  });
  window.webContents.on("did-navigate-in-page", (_event, url) => {
    // SPA history transitions can bypass will-navigate.
    if (isExplicitLogout(url, currentOrigin))
      void clearDraftsForHostedLogout(url, { alsoClearSession: true });
    persistRoute(url);
    if (isLoginOrLogout(url, currentOrigin)) {
      vaultConsole?.invalidate();
      downloadCenter.invalidate();
      ownerCache = null;
      identityEpoch++;
      computerConsole?.invalidate();
      kosworkWorkCycle?.invalidate();
      kosworkBrowser?.invalidate();
      draftSessionGate.reset();
    } else void restoreAfterAuthentication();
  });
  window.webContents.on("render-process-gone", () => {
    deferredRoute = preferences.get().lastPath;
    void showConnection(
      "Окно Kosmora завершилось аварийно. Перезапустите соединение; сообщение не будет отправлено автоматически."
    );
  });

  window.webContents.on("will-redirect", (event, url) => {
    if (isAllowedRemoteNavigation(url, currentOrigin)) return;
    event.preventDefault();
    // Foreign origins and file:/data:/custom protocols never navigate the Electron window.
  });

  window.webContents.on(
    "did-fail-load",
    (_event, errorCode, _description, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || !currentOrigin || connectionAttemptPhase === "load")
        return;
      if (isAllowedRemoteNavigation(validatedURL, currentOrigin)) {
        try {
          const parsed = new URL(validatedURL);
          deferredRoute =
            safeWorkspaceRoute(parsed.pathname + parsed.search) ||
            deferredRoute ||
            (preferences.get().restorePage ? preferences.get().lastPath : "/");
        } catch {
          /* keep the last verified route */
        }
        void showConnection("Соединение с Kosmora потеряно. Сохранённый адрес не изменён.");
      }
    }
  );
}

function installSessionPolicy(browserSession) {
  if (downloadPolicyInstalled) return;
  downloadPolicyInstalled = true;

  browserSession.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false)
  );
  browserSession.setPermissionCheckHandler(() => false);

  browserSession.on("will-download", (event, item, sourceContents) => {
    const chain = item.getURLChain();
    if (
      !mainWindow ||
      mainWindow.isDestroyed() ||
      sourceContents !== mainWindow.webContents ||
      !isAllowedRemoteNavigation(sourceContents.getURL(), currentOrigin) ||
      !isAllowedDownload(chain.length ? chain : [item.getURL()], currentOrigin)
    ) {
      event.preventDefault();
      return;
    }
    const prefs = preferences.get();
    let directory = prefs.downloadDirectory || app.getPath("downloads");
    try {
      if (!fs.statSync(directory).isDirectory()) throw new Error("Не каталог");
      fs.accessSync(directory, fs.constants.W_OK);
    } catch {
      item.cancel();
      void dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: "Ошибка скачивания",
        message: "Папка назначения не существует или недоступна для записи.",
        detail: "Выберите доступную папку в меню «Файлы» и повторите скачивание вручную."
      });
      return;
    }
    try {
      const target = nextAvailableDownloadPath(directory, item.getFilename(), fs.existsSync);
      if (prefs.askWhereToSave)
        item.setSaveDialogOptions({ title: "Сохранить файл Kosmora", defaultPath: target });
      else item.setSavePath(target);
      const downloadId = randomUUID();
      activeDownloads.set(downloadId, item);
      downloadCenter.capture(downloadId, item);
      createMenu();
      item.once("done", (_event, state) => {
        activeDownloads.delete(downloadId);
        createMenu();
        if (state === "interrupted" && !guiAcceptanceMode)
          void dialog.showMessageBox(mainWindow, {
            type: "warning",
            title: "Ошибка скачивания",
            message: "Не удалось сохранить файл.",
            detail:
              "Проверьте место на диске и права доступа к каталогу. Повторная загрузка не запускается автоматически."
          });
      });
    } catch {
      item.cancel();
      void dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: "Ошибка скачивания",
        message: "Невозможно назначить путь сохранения. Выберите другую папку."
      });
    }
  });
}

function createMenu() {
  const pref = preferences.get();
  const toggle = (key, value) => {
    preferences.update({ [key]: value });
    if (key === "trayEnabled") refreshTray();
    createMenu();
  };
  const template = [
    {
      label: "Kosmora",
      submenu: [
        {
          label: "Сменить сервер…",
          accelerator: "Ctrl+Shift+K",
          click: () => void showConnection()
        },
        { label: "Выйти и удалить локальные данные…", click: () => void nativeLogout() },
        { type: "separator" },
        {
          label: "Состояние локального профиля…",
          click: () => void showProfileStatus()
        },
        {
          label: "Выход",
          click: () => {
            isQuitting = true;
            app.quit();
          }
        }
      ]
    },
    {
      label: "Справка",
      submenu: [
        {
          label: "Начало работы…",
          click: () => void showGettingStarted()
        }
      ]
    },
    {
      label: "Koswork",
      submenu: [
        {
          label: "Локальное хранилище…",
          enabled: !!vaultConsole,
          click: () =>
            void vaultConsole?.show().catch(() =>
              dialog.showMessageBox(mainWindow, {
                type: "info",
                message: "Для хранилища нужен подтверждённый вход в Kosmora."
              })
            )
        },
        {
          label: "Рабочая задача…",
          enabled: !!kosworkWorkCycle,
          click: () => {
            void kosworkWorkCycle?.show().catch(() =>
              dialog.showMessageBox(mainWindow, {
                type: "info",
                message: "Для задачи Koswork нужен подтверждённый вход в приложение."
              })
            );
          }
        },
        { label: "Остановить задачу", click: () => kosworkWorkCycle?.stop() },
        {
          label: "Управление компьютером…",
          enabled: !!computerConsole,
          click: () => void computerConsole?.show()
        },
        {
          label: "Браузер Koswork…",
          enabled: !!kosworkBrowser,
          click: () => {
            void kosworkBrowser?.show().catch(() =>
              dialog.showMessageBox(mainWindow, {
                type: "info",
                message: "Для браузера Koswork нужен подтверждённый вход в приложение."
              })
            );
          }
        },
        { label: "Остановить браузер", click: () => kosworkBrowser?.stop() },
        {
          label: "Остановить управление",
          click: () => {
            kosworkWorkCycle?.stop();
            computerConsole?.stop();
          }
        }
      ]
    },
    {
      label: "Файлы",
      submenu: [
        {
          label: "Центр загрузок…",
          accelerator: "Ctrl+J",
          click: () => void downloadCenter.show()
        },
        { type: "separator" },
        {
          label: "Отменить текущие скачивания",
          enabled: activeDownloads.size > 0,
          click: () => {
            for (const item of activeDownloads.values()) item.cancel();
            activeDownloads.clear();
            createMenu();
          }
        },
        { type: "separator" },
        {
          label: "Выбрать папку загрузок…",
          click: async () => {
            const choice = await dialog.showOpenDialog(mainWindow, {
              title: "Папка загрузок Kosmora",
              properties: ["openDirectory", "createDirectory"],
              defaultPath: pref.downloadDirectory || app.getPath("downloads")
            });
            if (!choice.canceled && choice.filePaths[0])
              preferences.update({ downloadDirectory: choice.filePaths[0] });
          }
        },
        {
          label: "Вернуть стандартную папку загрузок",
          click: () => preferences.update({ downloadDirectory: null })
        },
        {
          label: "Спрашивать, куда сохранить",
          type: "checkbox",
          checked: pref.askWhereToSave,
          click: (item) => toggle("askWhereToSave", item.checked)
        },
        { type: "separator" },
        {
          label: "Открыть папку загрузок",
          click: () =>
            shell.openPath(preferences.get().downloadDirectory || app.getPath("downloads"))
        }
      ]
    },
    {
      label: "Настройки",
      submenu: [
        {
          label: "Восстанавливать последнюю страницу",
          type: "checkbox",
          checked: pref.restorePage,
          click: (item) => toggle("restorePage", item.checked)
        },
        {
          label: "Оставлять Kosmora в трее при закрытии",
          type: "checkbox",
          checked: pref.trayEnabled,
          click: (item) => toggle("trayEnabled", item.checked)
        },
        {
          label: "Проверять обновления при запуске",
          type: "checkbox",
          checked: pref.checkUpdatesOnStart,
          click: (item) => toggle("checkUpdatesOnStart", item.checked)
        },
        {
          label: "Уведомлять об обновлениях",
          type: "checkbox",
          checked: pref.notifyUpdates,
          click: (item) => toggle("notifyUpdates", item.checked)
        }
      ]
    },
    {
      label: "Обновления",
      submenu: [
        { label: `Версия ${app.getVersion()}`, enabled: false },
        {
          label: "Проверить подписанный релиз…",
          enabled: Boolean(updateTrust.publicKeyPem),
          click: () => void checkUpdates({ interactive: true })
        },
        {
          label: "Показать предыдущий проверенный установщик…",
          enabled: Boolean(updateTrust.publicKeyPem),
          click: () => void showRollbackCandidate()
        }
      ]
    },
    {
      label: "Вид",
      submenu: [
        { role: "reload", label: "Обновить" },
        { role: "forceReload", label: "Обновить без кэша" },
        { type: "separator" },
        { role: "resetZoom", label: "Масштаб 100%" },
        { role: "zoomIn", label: "Увеличить" },
        { role: "zoomOut", label: "Уменьшить" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Полный экран" }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow() {
  const browserSession = session.fromPartition(SESSION_PARTITION, { cache: true });
  installSessionPolicy(browserSession);

  const savedWindow = preferences.get();
  const windowBounds = restoredBounds(savedWindow.bounds, screen.getAllDisplays());
  mainWindow = new BrowserWindow({
    ...(windowBounds || { width: 1440, height: 900 }),
    minWidth: 900,
    minHeight: 640,
    backgroundColor: "#ffffff",
    show: false,
    title: "Kosmora",
    webPreferences: {
      partition: SESSION_PARTITION,
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: true
    }
  });

  installNavigationGuards(mainWindow);
  if (savedWindow.maximized) mainWindow.maximize();
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("blur", () => voiceDialog.close());
  mainWindow.on("hide", endVoiceDialog);
  mainWindow.on("minimize", endVoiceDialog);
  mainWindow.on("resize", deferWindowState);
  mainWindow.on("move", deferWindowState);
  mainWindow.on("close", (event) => {
    clearTimeout(saveWindowTimer);
    saveWindowState();
    if (preferences.get().trayEnabled && !isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.webContents.on("did-start-navigation", (_event, _url, _inPlace, main) => {
    if (main) stopWake();
  });
  mainWindow.webContents.on("render-process-gone", stopWake);
  mainWindow.on("closed", () => {
    stopWake();
    mainWindow = null;
  });

  const saved = readSavedOrigin();
  currentOrigin = saved.saved ? saved.origin : null;
  if (!saved.saved) {
    await showConnection();
    return;
  }
  await openOrigin(saved.origin);
}

const draftQueues = new Map();
function isFormaSurface(event) {
  // Pure local geometry, not a desktop-control grant. A restored chat can have
  // only ?chat=id in its URL; query parameters are not an authorization boundary.
  return isTrustedRemoteEvent(event);
}
ipcMain.handle("kosmora:forma", async (event, input) => {
  if (!isFormaSurface(event) || !input || typeof input !== "object")
    return { ok: false, message: "FORMA_ACCESS_DENIED" };
  const { action, scope, source, id, goal, dimensions } = input;
  if (
    ![
      "status",
      "install",
      "history",
      "build",
      "cancel",
      "agent",
      "resume",
      "agent-status",
      "discard",
      "remove"
    ].includes(action) ||
    Object.keys(input).some(
      (k) => !["action", "scope", "source", "id", "goal", "dimensions"].includes(k)
    )
  )
    return { ok: false, message: "FORMA_INPUT_REJECTED" };
  const epoch = identityEpoch,
    origin = currentOrigin,
    documentVersion = draftSessionGate.documentVersion(),
    frameUrl = event.senderFrame.url;
  const owner = await verifiedOwner();
  const current = () =>
    isFormaSurface(event) &&
    epoch === identityEpoch &&
    origin === currentOrigin &&
    documentVersion === draftSessionGate.documentVersion() &&
    event.senderFrame.url === frameUrl;
  if (!owner || !current()) return { ok: false, message: "FORMA_ACCESS_DENIED" };
  if (action === "status")
    return {
      ok: true,
      installed: verifyFormaRuntime(formaRuntimeRoot),
      version: "0.4.5",
      agent_supported: true
    };
  try {
    if (action === "install") {
      if (!formaInstallation)
        formaInstallation = installFormaRuntime(formaRuntimeRoot, (url, options) =>
          net.fetch(url, options)
        ).finally(() => {
          formaInstallation = null;
        });
      await formaInstallation;
      return current()
        ? { ok: true, installed: true, version: "0.4.5" }
        : { ok: false, message: "FORMA_ACCESS_DENIED" };
    }
    if (typeof scope !== "string" || !scope || scope.length > 400)
      throw Error("FORMA_INPUT_REJECTED");
    const namespace = owner + "\0" + origin;
    if (action === "history") return { ok: true, records: formaHistory.list(namespace, scope) };
    if (action === "agent-status") {
      const state = formaJournal.read(namespace, scope);
      return {
        ok: true,
        agent: formaPublicState(
          state,
          !!state && formaJobs.has(namespace + "\0" + scope + "\0" + state.id)
        )
      };
    }
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) throw Error("FORMA_INPUT_REJECTED");
    const key = namespace + "\0" + scope + "\0" + id;
    if (action === "cancel") {
      const job = formaJobs.get(key);
      job?.controller.abort();
      await job?.cancelRemote?.().catch(() => {});
      return { ok: true };
    }
    if (action === "discard") {
      if (formaJobs.size) throw Error("FORMA_BUSY");
      const state = formaJournal.read(namespace, scope);
      if (state && state.id !== id) throw Error("FORMA_INPUT_REJECTED");
      if (state) {
        const client = createFormaChatClient({
          expected: { owner, origin },
          identity: async () => {
            const verified = await verifiedOwner();
            return verified ? { owner: verified, origin: currentOrigin } : null;
          },
          fetch: (url, options) => mainWindow.webContents.session.fetch(url, options)
        });
        if (state.pending?.run_id) await client.cancel(state.pending.run_id);
        if (!current()) throw Error("FORMA_CANCELLED");
        state.status = "cancelled";
        formaJournal.write(namespace, scope, state);
      }
      return { ok: true };
    }
    if (action === "remove") {
      if (formaJobs.size) throw Error("FORMA_BUSY");
      return { ok: true, records: formaHistory.remove(namespace, scope, id) };
    }
    const build = async (value, signal) => {
      const result = await executeFormaModel({
        root: formaRuntimeRoot,
        source: value,
        signal,
        spawnWorker: (worker) =>
          utilityProcess.fork(worker, [], { env: {}, serviceName: "Kosmora 3D", stdio: "ignore" })
      });
      if (!current() || (await verifiedOwner()) !== owner || !current())
        throw Error("FORMA_CANCELLED");
      return {
        ...formaHistory.save(namespace, scope, value, result),
        analysis: result.analysis,
        spec: result.spec
      };
    };
    if (action === "agent" || action === "resume") {
      if (!verifyFormaRuntime(formaRuntimeRoot)) throw Error("FORMA_NOT_INSTALLED");
      if (formaJobs.size) throw Error("FORMA_BUSY");
      const controller = new AbortController();
      const client = createFormaChatClient({
        expected: { owner, origin },
        live: current,
        identity: async () => {
          const verified = await verifiedOwner();
          return verified ? { owner: verified, origin: currentOrigin } : null;
        },
        fetch: (url, options) => mainWindow.webContents.session.fetch(url, options)
      });
      formaJobs.set(key, { controller, cancelRemote: () => client.cancelActive() });
      const monitor = setInterval(() => {
        if (!current()) controller.abort();
      }, 200);
      const deadline = setTimeout(() => controller.abort(), 30 * 60000);
      try {
        const result = await runFormaAgent({
          id,
          goal,
          source,
          dimensions,
          resume: action === "resume",
          client,
          journal: formaJournal,
          history: formaHistory,
          namespace,
          scope,
          build,
          signal: controller.signal,
          current
        });
        if (!current() || (await verifiedOwner()) !== owner || !current())
          throw Error("FORMA_CANCELLED");
        return { ok: true, ...result };
      } catch (error) {
        if (controller.signal.aborted) throw Error("FORMA_CANCELLED");
        throw error;
      } finally {
        clearInterval(monitor);
        clearTimeout(deadline);
        formaJobs.delete(key);
      }
    }
    const previous = formaHistory
      .list(namespace, scope)
      .findLast((record) => record.source === source);
    if (previous?.analysis?.coordinate_system === "Y_UP_METRES_V1")
      return { ok: true, record: previous };
    if (formaJobs.size) throw Error("FORMA_BUSY");
    const controller = new AbortController();
    const timer = setInterval(() => {
      if (!current()) controller.abort();
    }, 200);
    formaJobs.set(key, { controller });
    try {
      const record = await build(source, controller.signal);
      return { ok: true, record };
    } finally {
      clearInterval(timer);
      formaJobs.delete(key);
    }
  } catch (error) {
    return { ok: false, message: String(error.message || "FORMA_FAILED").slice(0, 1000) };
  }
});
function queueDraft(scope, task) {
  if (typeof scope !== "string" || scope.length > 100) return Promise.resolve({ ok: false });
  const previous = draftQueues.get(scope) || Promise.resolve();
  const result = previous.catch(() => undefined).then(task);
  draftQueues.set(scope, result);
  void result.then(
    () => {
      if (draftQueues.get(scope) === result) draftQueues.delete(scope);
    },
    () => {
      if (draftQueues.get(scope) === result) draftQueues.delete(scope);
    }
  );
  return result;
}

ipcMain.handle("kosmora:vault-open", async (event) => {
  if (!isTrustedRemoteEvent(event) || !vaultConsole) return { ok: false };
  try {
    await vaultConsole.show();
    return { ok: true };
  } catch {
    return { ok: false };
  }
});
ipcMain.handle("kosmora:vault-read-context", async (event) => {
  if (!isTrustedRemoteEvent(event)) return null;
  const data = await vaultConsole?.readContext();
  return isTrustedRemoteEvent(event) ? data : null;
});
ipcMain.handle("kosmora:vault-ack-context", async (event, id) => {
  if (isTrustedRemoteEvent(event) && typeof id === "string" && id.length <= 64)
    await vaultConsole?.ackContext(id);
});
ipcMain.handle("koswork:computer-open", async (event, input) => {
  if (
    !computerConsole ||
    !isTrustedRemoteEvent(event) ||
    !input ||
    typeof input.project !== "string" ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(input.project) ||
    typeof input.goal !== "string" ||
    !input.goal.trim() ||
    input.goal.length > 8000 ||
    Object.keys(input).length !== 2
  )
    return { ok: false };
  const epoch = identityEpoch;
  const owner = await verifiedOwner();
  if (!owner || epoch !== identityEpoch || !isTrustedRemoteEvent(event)) return { ok: false };
  await computerConsole.show(input);
  return { ok: true };
});

ipcMain.handle("koswork:stars-browser", async (event, input) => {
  const epoch = identityEpoch,
    origin = currentOrigin,
    doc = draftSessionGate.documentVersion();
  const current = () =>
    epoch === identityEpoch &&
    origin === currentOrigin &&
    doc === draftSessionGate.documentVersion() &&
    isTrustedRemoteEvent(event);
  if (
    !kosworkBrowser ||
    !current() ||
    !["open", "excerpt", "run", "preview", "agent-pages"].includes(input?.mode)
  )
    return { status: "unavailable" };
  try {
    const owner = await verifiedOwner();
    if (!owner || !current()) return { status: "unavailable" };
    const ctx = { owner, origin };
    await kosworkBrowser.show(null, null, ctx);
    if (!current()) return { status: "cancelled" };
    if (input.mode === "open") return { status: "opened" };
    const result =
      input.mode === "run"
        ? await kosworkBrowser.starsRun(ctx, input, current)
        : input.mode === "preview" || input.mode === "agent-pages"
          ? await kosworkBrowser.starsExcerpt(ctx, "chat", "preview", current, {
              list: input.mode === "agent-pages",
              target: input.target
            })
          : await kosworkBrowser.starsExcerpt(ctx, input.mission, input.agent, current);
    if (current() && (await verifiedOwner()) === owner && current()) return result;
  } catch {}
  return { status: "cancelled" };
});
ipcMain.handle("koswork:work-open", async (event, input) => {
  if (
    !kosworkWorkCycle ||
    !isTrustedRemoteEvent(event) ||
    !input ||
    typeof input.project !== "string" ||
    !/^[a-zA-Z0-9_-]{1,160}$/.test(input.project) ||
    typeof input.goal !== "string" ||
    !input.goal.trim() ||
    input.goal.length > 8000 ||
    Object.keys(input).length !== 2
  )
    return { ok: false };
  const epoch = identityEpoch,
    owner = await verifiedOwner();
  if (!owner || epoch !== identityEpoch || !isTrustedRemoteEvent(event)) return { ok: false };
  const origin = currentOrigin,
    documentVersion = draftSessionGate.documentVersion(),
    requestId = randomUUID();
  await kosworkWorkCycle.show(
    input,
    (result, ticket) =>
      deliverWorkResult({
        isCurrent: () =>
          epoch === identityEpoch &&
          origin === currentOrigin &&
          documentVersion === draftSessionGate.documentVersion() &&
          isTrustedRemoteEvent(event),
        verifyOwner: () => verifiedOwner(),
        expectedOwner: owner,
        allowSummary: () => kosworkWorkCycle.canReturnResult({ owner, origin }, input.project),
        send: (payload) => event.sender.send("koswork:work-result", payload),
        requestId,
        project: input.project,
        result,
        ticket
      }),
    { owner, origin },
    { requestId, document: `window:${documentVersion}` }
  );
  if (
    epoch !== identityEpoch ||
    origin !== currentOrigin ||
    documentVersion !== draftSessionGate.documentVersion() ||
    !isTrustedRemoteEvent(event)
  )
    return { ok: false };
  return { ok: true, request_id: requestId };
});

ipcMain.handle("cosmora:draft-load", async (event, scope) => {
  if (!isTrustedRemoteEvent(event)) return { ok: false, message: "Недоверенный источник." };
  const origin = currentOrigin;
  const version = draftSessionGate.documentVersion();
  const owner = await verifiedOwner();
  if (!owner || origin !== currentOrigin || !isTrustedRemoteEvent(event))
    return { ok: false, message: "Для восстановления черновика требуется подтверждённый вход." };
  // Validate before binding an untrusted IPC scope.
  try {
    const text = textDrafts.load(owner, origin, scope);
    if (!draftSessionGate.bindLoad(version, origin, owner, scope))
      return { ok: false, message: "Аккаунт или страница изменились. Обновите окно после входа." };
    return { ok: true, text };
  } catch {
    return { ok: false, message: "Не удалось прочитать черновик." };
  }
});
ipcMain.handle("cosmora:draft-save", (event, scope, text) => {
  if (!isTrustedRemoteEvent(event) || typeof text !== "string" || text.length > 128000)
    return { ok: false, message: "Недопустимый запрос сохранения." };
  const origin = currentOrigin;
  const epoch = identityEpoch;
  const version = draftSessionGate.documentVersion();
  return queueDraft(scope, async () => {
    if (origin !== currentOrigin || epoch !== identityEpoch)
      return { ok: false, message: "Сеанс изменился." };
    const owner = await verifiedOwner({ allowCachedWrite: true });
    if (
      !owner ||
      origin !== currentOrigin ||
      epoch !== identityEpoch ||
      !draftSessionGate.allowWrite(version, origin, owner, scope)
    )
      return { ok: false, message: "Аккаунт или страница изменились. Черновик не перенесён." };
    try {
      return textDrafts.save(owner, origin, scope, text);
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : "Невозможно сохранить черновик."
      };
    }
  });
});
// Best effort on pagehide/navigation: enqueue, never block window closing.
ipcMain.on("cosmora:draft-flush", (event, scope, text) => {
  if (!isTrustedRemoteEvent(event) || typeof text !== "string" || text.length > 128000) return;
  // pagehide IPC is dispatched before the old document is destroyed. A
  // network identity roundtrip here would routinely lose the last keystrokes
  // after did-navigate resets the document gate. Reuse ONLY the previously
  // server-confirmed, unexpired in-process owner and the loaded scope; write
  // the encrypted bounded text synchronously. No network/POST/retry occurs.
  const origin = currentOrigin;
  const owner = draftSessionGate.ownerForFlush(draftSessionGate.documentVersion(), origin, scope);
  if (
    !owner ||
    ownerCache?.owner !== owner ||
    ownerCache.origin !== origin ||
    ownerCache.expires <= Date.now()
  )
    return;
  try {
    textDrafts.save(owner, origin, scope, text);
  } catch {
    /* no plaintext fallback or hidden retry */
  }
});
ipcMain.handle("cosmora:draft-clear", (event, scope) => {
  if (!isTrustedRemoteEvent(event)) return { ok: false };
  const origin = currentOrigin;
  const epoch = identityEpoch;
  const version = draftSessionGate.documentVersion();
  return queueDraft(scope, async () => {
    if (origin !== currentOrigin || epoch !== identityEpoch) return { ok: false };
    const owner = await verifiedOwner();
    if (
      !owner ||
      origin !== currentOrigin ||
      epoch !== identityEpoch ||
      !draftSessionGate.allowWrite(version, origin, owner, scope)
    )
      return { ok: false };
    try {
      textDrafts.clearScope(owner, origin, scope);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
});

ipcMain.handle("cosmora:connection-state", (event) => {
  if (!isTrustedConnectionEvent(event)) throw new Error("Untrusted desktop IPC caller.");
  const saved = readSavedOrigin();
  return {
    origin: saved.origin,
    ...connectionViewState({
      hasSavedOrigin: saved.saved,
      message: connectionMessage,
      connecting: connectionAttemptGate.isInFlight()
    })
  };
});

ipcMain.handle("cosmora:connect", async (event, payload) => {
  if (!isTrustedConnectionEvent(event))
    return { ok: false, message: "Недоверенный источник запроса." };
  let origin;
  try {
    origin = normalizeServerOrigin(payload?.origin);
  } catch (cause) {
    return {
      ok: false,
      message: cause instanceof Error ? cause.message : "Адрес Kosmora имеет неверный формат."
    };
  }
  return openOrigin(origin, { persist: true });
});

ipcMain.handle("cosmora:retry", async (event) => {
  if (!isTrustedConnectionEvent(event))
    return { ok: false, message: "Недоверенный источник запроса." };
  const saved = readSavedOrigin();
  if (!saved.saved) return { ok: false, message: "Сначала укажите сервер Kosmora." };
  currentOrigin = saved.origin;
  return openOrigin(saved.origin);
});

ipcMain.handle("cosmora:cancel-connect", (event) => {
  if (!isTrustedConnectionEvent(event))
    return { ok: false, message: "Недоверенный источник запроса." };
  // Cancellation only fences the health-check stage. Once the switch has
  // started mutating local data, the attempt runs to completion to keep the
  // profile consistent; the user sees that result instead.
  if (connectionAttemptPhase !== "probe") {
    connectionMessage =
      "Проверка уже завершилась или выполняется смена сервера — дождитесь результата.";
    return {
      ok: false,
      stale: true,
      message: connectionMessage
    };
  }
  const canceled = connectionAttemptGate.cancelPending();
  const saved = readSavedOrigin();
  if (canceled) {
    connectionMessage = "Проверка подключения отменена. Сохранённый адрес не изменён.";
    connectionAttemptPhase = "idle";
  }
  try {
    if (mainWindow && !mainWindow.isDestroyed())
      mainWindow.webContents.send("cosmora:connection-state-changed");
  } catch {
    /* window closing; renderer state read will re-sync on next open */
  }
  return { ok: canceled, origin: saved.origin, saved: saved.saved };
});

if (gotSingleInstanceLock) {
  app.on("second-instance", (_event, commandLine) => {
    const route = deepLinkFromArgv(commandLine);
    if (route) {
      pendingDeepLink = route;
      void openRoute(route)
        .then((opened) => {
          if (opened) pendingDeepLink = null;
        })
        .catch(() => {});
    }
    revealWindow();
  });
  app.on("open-url", (event, url) => {
    event.preventDefault();
    const route = deepLinkFromArgv([url]);
    if (route) {
      pendingDeepLink = route;
      void openRoute(route)
        .then((opened) => {
          if (opened) pendingDeepLink = null;
        })
        .catch(() => {});
    }
    revealWindow();
  });

  app.whenReady().then(async () => {
    powerMonitor.on("lock-screen", stopWake);
    powerMonitor.on("suspend", stopWake);
    app.setAppUserModelId("com.cosmora.desktop");

    if (smokeMode) {
      try {
        const payload = createSmokePayload({
          version: app.getVersion(),
          isPackaged: app.isPackaged,
          execPath: process.execPath,
          appPath: app.getAppPath(),
          resourcesPath: process.resourcesPath,
          userDataPath: app.getPath("userData"),
          platform: process.platform,
          arch: process.arch
        });
        writeSmokeMarker({
          outputPath: process.env.COSMORA_SMOKE_OUTPUT,
          tempDir: app.getPath("temp"),
          payload
        });
        app.quit();
        return;
      } catch (cause) {
        console.error(cause instanceof Error ? cause.message : cause);
        app.exit(1);
        return;
      }
    }

    if (app.isPackaged) app.setAsDefaultProtocolClient("kosmora");
    const browserSession = session.fromPartition(SESSION_PARTITION, { cache: true });
    updates = createUpdateService({
      fetcher: (url, options) => browserSession.fetch(url, options),
      origin: () => currentOrigin,
      currentVersion: () => app.getVersion(),
      userData: app.getPath("userData"),
      publicKeyPem: updateTrust.publicKeyPem
    });
    createMenu();
    refreshTray();
    await createMainWindow();
    startConnectivityMonitor();
    if (preferences.get().checkUpdatesOnStart && currentOrigin && !guiAcceptanceMode)
      void checkUpdates();
    if (guiAcceptanceMode) {
      try {
        await runPackagedGuiAcceptance({
          app,
          getMainWindow: () => mainWindow,
          getDownloadWindow: () =>
            BrowserWindow.getAllWindows().find(
              (window) =>
                window.webContents.getURL() ===
                pathToFileURL(path.join(__dirname, "downloads.html")).toString()
            ),
          preferences,
          downloadCenter,
          readSavedOrigin,
          setConnectionObserver: (observer) => {
            observeSmokeConnection = observer;
          }
        });
      } catch (cause) {
        console.error(cause instanceof Error ? cause.stack || cause.message : cause);
        app.exit(1);
      }
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });

  app.on("before-quit", () => {
    clearInterval(connectivityTimer);
    isQuitting = true;
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" && !isQuitting) app.quit();
  });
}
