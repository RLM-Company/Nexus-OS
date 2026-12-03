"use strict";

const path = require("node:path");

const DEFAULT_SERVER_ORIGIN = "https://169.40.37.208";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

function normalizeServerOrigin(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error("Укажите адрес Kosmora.");
  }

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("Адрес Kosmora имеет неверный формат.");
  }

  const isSecureRemote = parsed.protocol === "https:";
  const isLocalHttp = parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
  if (!isSecureRemote && !isLocalHttp) {
    throw new Error("Для удалённого сервера требуется HTTPS. HTTP разрешён только для localhost.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Не помещайте логин или пароль в адрес сервера.");
  }
  if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
    throw new Error("Укажите только origin сервера без пути, query-параметров и fragment.");
  }

  return parsed.origin;
}

function readConnectionOrigin(read) {
  try {
    return { origin: normalizeServerOrigin(JSON.parse(read()).origin), saved: true };
  } catch {
    return { origin: DEFAULT_SERVER_ORIGIN, saved: false };
  }
}

function isAllowedRemoteNavigation(value, origin) {
  if (!origin) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password &&
      parsed.origin === origin
    );
  } catch {
    return false;
  }
}

function isSafeExternalUrl(value) {
  try {
    const parsed = new URL(value);
    return EXTERNAL_PROTOCOLS.has(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function isAllowedDownloadUrl(value, origin) {
  if (isAllowedRemoteNavigation(value, origin)) return true;
  if (!origin) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "blob:" && parsed.origin === origin;
  } catch {
    return false;
  }
}

function isAllowedDownload(urlChain, origin) {
  if (!origin || !Array.isArray(urlChain) || urlChain.length === 0) return false;
  return urlChain.every((value) => isAllowedDownloadUrl(value, origin));
}

function safeDownloadFilename(value) {
  const fallback = "cosmora-result";
  const source = typeof value === "string" && value.trim() ? value.trim() : fallback;
  const cleaned = source
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 180);
  return cleaned || fallback;
}

function nextAvailableDownloadPath(directory, filename, existsSync, pathApi = path) {
  const safe = safeDownloadFilename(filename);
  const extension = pathApi.extname(safe);
  const stem = extension ? safe.slice(0, -extension.length) : safe;
  let candidate = pathApi.join(directory, safe);
  let suffix = 1;
  while (existsSync(candidate)) {
    candidate = pathApi.join(directory, `${stem} (${suffix})${extension}`);
    suffix += 1;
  }
  return candidate;
}

function createLatestAttemptGate() {
  let generation = 0;
  let inFlight = false;
  return {
    begin() {
      generation += 1;
      inFlight = true;
      return generation;
    },
    finish(value) {
      if (value === generation) inFlight = false;
    },
    // Cancels every in-flight attempt: they become stale, and the busy flag
    // is cleared immediately. The old saved origin is not modified by this;
    // a superseded attempt can neither persist nor load over the decision.
    cancelPending() {
      if (!inFlight) return false;
      generation += 1;
      inFlight = false;
      return true;
    },
    isCurrent(value) {
      return value === generation;
    },
    isInFlight() {
      return inFlight;
    }
  };
}

function connectionViewState({ hasSavedOrigin, message = "", connecting = false } = {}) {
  return {
    mode: hasSavedOrigin ? "offline" : "setup",
    message: typeof message === "string" ? message.slice(0, 500) : "",
    connecting: Boolean(connecting)
  };
}

function classifyConnectionError(cause, aborted = false) {
  if (aborted || cause?.name === "AbortError") return "TIMEOUT";
  if (cause?.message === "Redirect was cancelled") return "HTTP_REDIRECT";
  // Never publish arbitrary exception text. Electron puts Chromium codes in
  // Error.message while Node fixtures expose their native code on the cause.
  const reason = [cause?.code, cause?.cause?.code, cause?.message].join(" ");
  if (/ERR_CERT_|ERR_SSL_|CERT_|TLS_|SELF_SIGNED/.test(reason)) return "TLS";
  if (/ERR_NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/.test(reason)) return "DNS";
  if (/ERR_CONNECTION_REFUSED|ECONNREFUSED/.test(reason)) return "CONNECTION_REFUSED";
  if (/ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT|ETIMEDOUT/.test(reason)) return "TIMEOUT";
  if (/ERR_ABORTED/.test(reason)) return "NAVIGATION_ABORTED";
  return "NETWORK";
}

async function loadServerDocument(window, origin) {
  let httpStatus;
  const onDocument = (_event, url, status) => {
    if (isAllowedRemoteNavigation(url, origin)) httpStatus = status;
  };
  window.webContents.on("did-navigate", onDocument);
  try {
    await window.loadURL(origin);
    return { ok: httpStatus >= 200 && httpStatus < 300, httpStatus };
  } finally {
    window.webContents.removeListener("did-navigate", onDocument);
  }
}

function transportMessage(code, subject) {
  switch (code) {
    case "HTTP_REDIRECT":
      return "Сервер перенаправил проверку подключения. Проверьте адрес Kosmora.";
    case "TLS":
      return subject + ": ошибка TLS. Проверьте адрес и сертификат.";
    case "DNS":
      return subject + ": ошибка DNS. Проверьте имя сервера и сеть.";
    case "CONNECTION_REFUSED":
      return subject + ": соединение отклонено. Проверьте доступность сервера.";
    case "TIMEOUT":
      return subject + " не ответил вовремя. Повторите попытку.";
    default:
      return subject + ": ошибка соединения. Проверьте сеть и повторите попытку.";
  }
}

async function probeServer(browserSession, origin, { timeoutMs = 6000, observe } = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let stage = "health";
  let subject = "Сервер Kosmora";
  try {
    const requestOptions = {
      method: "GET",
      cache: "no-store",
      redirect: "manual",
      signal: controller.signal
    };
    observe?.(stage);
    let response = await browserSession.fetch(origin + "/api/v1/health", requestOptions);
    // The owner gateway protects the health route before the first sign-in.
    // Confirm its public login page is reachable, then let ordinary login proceed.
    observe?.(stage, { httpStatus: response.status });
    if (response.status === 401 && !response.redirected) {
      void response.body?.cancel().catch(() => {});
      stage = "login-probe";
      subject = "Страница входа Kosmora";
      observe?.(stage);
      response = await browserSession.fetch(origin + "/login", requestOptions);
      observe?.(stage, { httpStatus: response.status });
    }
    void response.body?.cancel().catch(() => {});
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      observe?.(stage, { code: "HTTP_REDIRECT" });
      return { ok: false, message: transportMessage("HTTP_REDIRECT", subject) };
    }
    if (response.status !== 200) {
      observe?.(stage, { code: "HTTP_STATUS" });
      return {
        ok: false,
        message: `${subject}: ошибка HTTP ${response.status}. Повторите попытку позже.`
      };
    }
    const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (type !== (stage === "health" ? "application/json" : "text/html")) {
      const loginInsteadOfApi = stage === "health" && type === "text/html";
      observe?.(stage, {
        code: loginInsteadOfApi ? "HTTP_LOGIN_INSTEAD_OF_API" : "HTTP_CONTENT_TYPE"
      });
      return {
        ok: false,
        message: loginInsteadOfApi
          ? "Сервер вернул страницу входа вместо API. Проверьте адрес Kosmora и настройки доступа."
          : `${subject}: неожиданный тип ответа. Проверьте адрес Kosmora.`
      };
    }
    return { ok: true };
  } catch (cause) {
    const code = classifyConnectionError(cause, controller.signal.aborted);
    observe?.(stage, { code });
    return { ok: false, message: transportMessage(code, subject) };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  DEFAULT_SERVER_ORIGIN,
  readConnectionOrigin,
  loadServerDocument,
  classifyConnectionError,
  probeServer,
  connectionViewState,
  createLatestAttemptGate,
  isAllowedDownload,
  isAllowedDownloadUrl,
  isAllowedRemoteNavigation,
  isSafeExternalUrl,
  nextAvailableDownloadPath,
  normalizeServerOrigin,
  safeDownloadFilename
};
