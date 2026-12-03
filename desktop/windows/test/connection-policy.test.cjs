"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const {
  connectionViewState,
  createLatestAttemptGate,
  isAllowedDownload,
  isAllowedDownloadUrl,
  isAllowedRemoteNavigation,
  isSafeExternalUrl,
  nextAvailableDownloadPath,
  normalizeServerOrigin,
  safeDownloadFilename
} = require("../connection-policy.cjs");

test("allows HTTPS origins and loopback HTTP only", () => {
  assert.equal(normalizeServerOrigin("https://13.141.51.16"), "https://13.141.51.16");
  assert.equal(normalizeServerOrigin("http://127.0.0.1:3000"), "http://127.0.0.1:3000");
  assert.throws(() => normalizeServerOrigin("http://example.com"), /HTTPS/);
});

test("rejects credentials, paths, query strings and fragments in the server address", () => {
  assert.throws(() => normalizeServerOrigin("https://user:secret@example.com"), /логин|пароль/);
  assert.throws(() => normalizeServerOrigin("https://example.com/app"), /origin/);
  assert.throws(() => normalizeServerOrigin("https://example.com/?token=secret"), /origin/);
  assert.throws(() => normalizeServerOrigin("https://example.com/#token"), /origin/);
});

test("keeps in-app navigation on the connected origin", () => {
  assert.equal(
    isAllowedRemoteNavigation("https://cosmora.example/projects/1", "https://cosmora.example"),
    true
  );
  assert.equal(isAllowedRemoteNavigation("https://example.com/", "https://cosmora.example"), false);
  assert.equal(isAllowedRemoteNavigation("javascript:alert(1)", "https://cosmora.example"), false);
  assert.equal(
    isAllowedRemoteNavigation(
      "https://user:pass@cosmora.example/github",
      "https://cosmora.example"
    ),
    false
  );
});

test("opens only ordinary safe external schemes", () => {
  assert.equal(isSafeExternalUrl("https://example.com/docs"), true);
  assert.equal(isSafeExternalUrl("mailto:owner@example.com"), true);
  assert.equal(isSafeExternalUrl("file:///C:/secret.txt"), false);
  assert.equal(isSafeExternalUrl("javascript:alert(1)"), false);
  assert.equal(isSafeExternalUrl("https://user:secret@example.com"), false);
});

test("download chain must remain entirely on the active Kosmora origin", () => {
  assert.equal(
    isAllowedDownload(
      ["https://cosmora.example/a", "https://cosmora.example/b"],
      "https://cosmora.example"
    ),
    true
  );
  assert.equal(
    isAllowedDownload(
      ["https://cosmora.example/a", "https://cdn.example/b"],
      "https://cosmora.example"
    ),
    false
  );
  assert.equal(isAllowedDownload([], "https://cosmora.example"), false);
});

test("allows only same-origin blob downloads and rejects foreign/local schemes", () => {
  assert.equal(
    isAllowedDownloadUrl("blob:https://cosmora.example/8f7b", "https://cosmora.example"),
    true
  );
  assert.equal(
    isAllowedDownloadUrl("blob:https://evil.example/8f7b", "https://cosmora.example"),
    false
  );
  assert.equal(isAllowedDownloadUrl("data:text/plain,secret", "https://cosmora.example"), false);
  assert.equal(isAllowedDownloadUrl("file:///C:/secret.txt", "https://cosmora.example"), false);
  assert.equal(
    isAllowedDownload(
      ["https://cosmora.example/file", "blob:https://cosmora.example/8f7b"],
      "https://cosmora.example"
    ),
    true
  );
  assert.equal(
    isAllowedDownload(
      ["https://cosmora.example/file", "blob:https://evil.example/8f7b"],
      "https://cosmora.example"
    ),
    false
  );
});

test("sanitizes downloads and avoids overwriting existing files", () => {
  assert.equal(safeDownloadFilename('report<final>:"?.md'), "report_final____.md");
  const seen = new Set([
    path.join("Downloads", "result.md"),
    path.join("Downloads", "result (1).md")
  ]);
  const chosen = nextAvailableDownloadPath("Downloads", "result.md", (value) => seen.has(value));
  assert.equal(chosen, path.join("Downloads", "result (2).md"));
});

test("connection screen distinguishes first setup from saved-server recovery", () => {
  assert.deepEqual(connectionViewState({ hasSavedOrigin: false }), {
    mode: "setup",
    message: "",
    connecting: false
  });
  assert.deepEqual(connectionViewState({ hasSavedOrigin: true, message: "offline" }), {
    mode: "offline",
    message: "offline",
    connecting: false
  });
});

test("latest connection attempt wins and stale completion cannot clear busy state", () => {
  const gate = createLatestAttemptGate();
  const first = gate.begin();
  const second = gate.begin();
  assert.equal(gate.isCurrent(first), false);
  assert.equal(gate.isCurrent(second), true);
  assert.equal(gate.isInFlight(), true);
  gate.finish(first);
  assert.equal(gate.isInFlight(), true);
  gate.finish(second);
  assert.equal(gate.isInFlight(), false);
});

test("cancelling the pending probe wins over late probe answers", () => {
  const gate = createLatestAttemptGate();
  const attempt = gate.begin();
  assert.equal(gate.isInFlight(), true);
  assert.equal(gate.cancelPending(), true);
  assert.equal(gate.isInFlight(), false);
  // The superseded attempt is no longer current: it cannot persist an origin,
  // load a page or report its failure to the user.
  assert.equal(gate.isCurrent(attempt), false);
  // Its eventual finish must not resurrect the canceled state.
  gate.finish(attempt);
  assert.equal(gate.isInFlight(), false);
  assert.equal(gate.begin(), attempt + 2);
});

test("cancel without an in-flight attempt is a no-op", () => {
  const gate = createLatestAttemptGate();
  assert.equal(gate.isInFlight(), false);
  assert.equal(gate.cancelPending(), false);
  const attempt = gate.begin();
  gate.finish(attempt);
  assert.equal(gate.cancelPending(), false);
});

test("a canceled generation is superseded by the next attempt", () => {
  const gate = createLatestAttemptGate();
  const canceled = gate.begin();
  gate.cancelPending();
  const next = gate.begin();
  assert.equal(gate.isCurrent(canceled), false);
  assert.equal(gate.isCurrent(next), true);
  assert.equal(gate.isInFlight(), true);
});

test("the release probe separates protected health, HTTP failure, redirect and transport", async (t) => {
  const { createServer } = require("node:http");
  const { once } = require("node:events");
  const { probeServer } = require("../connection-policy.cjs");
  let mode = "protected";
  const server = createServer((request, response) => {
    if (request.url === "/login")
      return response
        .writeHead(200, { "content-type": mode === "bad-login" ? "application/json" : "text/html" })
        .end();
    if (mode === "redirect") return response.writeHead(307, { location: "/login?hidden=1" }).end();
    if (mode === "unexpected") return response.writeHead(502).end();
    if (mode === "login-instead-of-health")
      return response.writeHead(200, { "content-type": "text/html" }).end("<form>Login</form>");
    if (mode === "healthy")
      return response
        .writeHead(200, { "content-type": "application/json; charset=utf-8" })
        .end("{}");
    response.writeHead(401).end();
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const results = [];
  const observe = (stage, detail) => {
    if (detail) results.push({ stage, ...detail });
  };
  assert.equal((await probeServer({ fetch }, origin, { observe })).ok, true);
  mode = "login-instead-of-health";
  const misplacedLogin = await probeServer({ fetch }, origin, { observe });
  assert.equal(misplacedLogin.ok, false);
  assert.match(misplacedLogin.message, /страницу входа вместо API/);
  mode = "bad-login";
  assert.equal((await probeServer({ fetch }, origin, { observe })).ok, false);
  mode = "healthy";
  assert.equal((await probeServer({ fetch }, origin, { observe })).ok, true);
  mode = "redirect";
  assert.equal((await probeServer({ fetch }, origin, { observe })).ok, false);
  mode = "unexpected";
  assert.equal((await probeServer({ fetch }, origin, { observe })).ok, false);
  const transport = (code) => ({
    fetch: () => {
      throw Object.assign(new Error("https://private.invalid/?cookie=hidden"), { code });
    }
  });
  assert.equal(
    (await probeServer(transport("ERR_CERT_AUTHORITY_INVALID"), origin, { observe })).ok,
    false
  );
  assert.equal((await probeServer(transport("ECONNREFUSED"), origin, { observe })).ok, false);
  assert.deepEqual(results, [
    { stage: "health", httpStatus: 401 },
    { stage: "login-probe", httpStatus: 200 },
    { stage: "health", httpStatus: 200 },
    { stage: "health", code: "HTTP_LOGIN_INSTEAD_OF_API" },
    { stage: "health", httpStatus: 401 },
    { stage: "login-probe", httpStatus: 200 },
    { stage: "login-probe", code: "HTTP_CONTENT_TYPE" },
    { stage: "health", httpStatus: 200 },
    { stage: "health", httpStatus: 307 },
    { stage: "health", code: "HTTP_REDIRECT" },
    { stage: "health", httpStatus: 502 },
    { stage: "health", code: "HTTP_STATUS" },
    { stage: "health", code: "TLS" },
    { stage: "health", code: "CONNECTION_REFUSED" }
  ]);
});

test("failed connection reports the specific stage without exposing server details", async () => {
  const { probeServer } = require("../connection-policy.cjs");
  const origin = "https://private.example";
  const fail = (code) => ({
    fetch: async () => {
      throw Object.assign(new Error(origin + "/private?token=hidden"), { code });
    }
  });
  assert.match((await probeServer(fail("ERR_NAME_NOT_RESOLVED"), origin)).message, /DNS/);
  assert.match((await probeServer(fail("ERR_CERT_COMMON_NAME_INVALID"), origin)).message, /TLS/);
  const responses = [new Response("", { status: 401 }), new Response("", { status: 503 })];
  const result = await probeServer({ fetch: async () => responses.shift() }, origin);
  assert.equal(result.ok, false);
  assert.match(result.message, /страниц.*входа.*HTTP 503/i);
  assert.doesNotMatch(result.message, /private|hidden/);
});

test("connection setup offers the current server and saved profiles keep their own origin", () => {
  const { readConnectionOrigin } = require("../connection-policy.cjs");
  assert.deepEqual(
    readConnectionOrigin(() => {
      throw Error("missing profile");
    }),
    {
      saved: false,
      origin: "https://169.40.37.208"
    }
  );
  assert.deepEqual(
    readConnectionOrigin(() => '{"origin":"https://13.141.51.16"}'),
    {
      saved: true,
      origin: "https://13.141.51.16"
    }
  );
});

test("a successful health probe does not make a failed login document successful", async () => {
  const { EventEmitter } = require("node:events");
  const { loadServerDocument } = require("../connection-policy.cjs");
  const origin = "https://private.example";
  const webContents = new EventEmitter();
  let httpStatus = 503;
  const window = {
    webContents,
    async loadURL(url) {
      assert.equal(url, origin);
      webContents.emit("did-navigate", {}, origin + "/login", httpStatus);
    }
  };
  assert.deepEqual(await loadServerDocument(window, origin), { ok: false, httpStatus: 503 });
  assert.equal(webContents.listenerCount("did-navigate"), 0);
  httpStatus = 200;
  assert.deepEqual(await loadServerDocument(window, origin), { ok: true, httpStatus: 200 });
});
