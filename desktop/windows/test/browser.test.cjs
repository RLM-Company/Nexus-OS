"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  { EventEmitter } = require("node:events"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { createBrowserEngine } = require("../browser/engine.cjs");

test("a queued action with an obsolete observation releases the device lease", async (t) => {
  const f = fixture(t);
  const signal = new AbortController().signal;
  await f.engine.open("https://example.test");
  const before = await f.engine.observe(signal);
  const first = f.engine.execute(
    { kind: "browser_open", url: "https://example.test/next" },
    before,
    signal
  );
  const stale = assert.rejects(
    f.engine.execute({ kind: "browser_tabs" }, before, signal),
    /BROWSER_STALE/
  );
  await Promise.all([first, stale]);
  assert.deepEqual(
    f.engine
      .state()
      .tabs.filter((x) => x.agentOpened)
      .map((x) => x.url),
    ["https://example.test/next"]
  );
  assert.equal(f.engine.state().deviceLease.native, null);
  const next = await f.engine.observe(signal);
  const result = await f.engine.execute({ kind: "browser_tabs" }, next, AbortSignal.timeout(1000));
  assert.ok(result.tabs.length > 0);
});
const { createBrowserProfiles } = require("../browser/profiles.cjs");
const { safeUrl, address, profileKey, createTaskGate } = require("../browser/policy.cjs");
const { validateComputerAction } = require("../computer-policy.cjs");
const { ComputerSession } = require("../computer-session.cjs");
const documentCode = require("../browser/document.cjs");
const searchCode = require("../browser/search.cjs");
const context = { owner: "owner", origin: "https://example.test" };
function fixture(t, options = {}) {
  const calls = [],
    views = [],
    session = new EventEmitter(),
    window = {
      contentView: { addChildView() {}, removeChildView() {} },
      isDestroyed: () => false,
      getContentSize: () => [1280, 840]
    };
  let onCommand = null,
    captures = 0,
    takeovers = 0;
  const nodes = [
    { ref: "e1", role: "a", name: "Next", href: "https://example.test/next", signature: "link" },
    { ref: "e2", role: "input", name: "Search", type: "text", signature: "input" },
    { ref: "e3", role: "button", name: "Send", submit: true, signature: "button" },
    { ref: "e4", role: "input", name: "Password", secret: true, signature: "secret" },
    { ref: "e5", role: "input", name: "Attach", upload: true, signature: "upload" }
  ];
  class View {
    constructor(options) {
      this.options = options;
      views.push(this);
      const web = (this.webContents = new EventEmitter());
      web.destroyed = false;
      web.value = "";
      web.isDestroyed = () => web.destroyed;
      web.getURL = () => web.url || "about:blank";
      web.isLoading = () => false;
      web.isCurrentlyAudible = () => false;
      web.setWindowOpenHandler = (fn) => (web.openHandler = fn);
      web.navigationHistory = {
        canGoBack: () => true,
        canGoForward: () => true,
        goBack: () => calls.push({ method: "back" }),
        goForward: () => {}
      };
      web.reload = () => calls.push({ method: "reload" });
      web.close = () => {
        web.destroyed = true;
      };
      web.downloadURL = (url) => calls.push({ method: "downloadURL", url });
      web.loadURL = async (url) => {
        web.url = url;
        calls.push({ method: "loadURL", url });
        web.emit("did-start-navigation", {}, url, false, true);
        web.emit("did-navigate", {}, url);
      };
      web.capturePage = async () => {
        captures++;
        await web.captureHook?.();
        return {
          getSize: () => ({ width: 960 }),
          resize() {
            return this;
          },
          toJPEG: () => Buffer.from([255, 216, 255, 217])
        };
      };
      let attached = false;
      web.debugger = {
        isAttached: () => attached,
        attach: () => {
          attached = true;
        },
        sendCommand: async (method, args = {}) => {
          calls.push({ method, args });
          await onCommand?.(method, args, web);
          if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "frame" } } };
          if (method === "Page.createIsolatedWorld") return { executionContextId: 12 };
          if (method === "Runtime.callFunctionOn") {
            const values = args.arguments.map((x) => x.value);
            if (args.functionDeclaration === documentCode.humanCheck)
              return { result: { value: false } };
            if (args.functionDeclaration === documentCode.capture) {
              web.snapshot = values[0];
              return {
                result: {
                  value: {
                    url: web.url,
                    title: "Fixture",
                    text: web.snapshotText ?? "Fixture page",
                    nodes: nodes.map((n) => ({ ...n })),
                    dirty: false
                  }
                }
              };
            }
            if (args.functionDeclaration === documentCode.readText) {
              await web.readerHook?.();
              return {
                result: {
                  value: {
                    text: web.readerText ?? "Reader fixture",
                    source_truncated: false,
                    skipped_frames: 0,
                    skipped_shadows: 0
                  }
                }
              };
            }
            if (args.functionDeclaration === searchCode.render) {
              web.searchData = values[0];
              return { result: { value: true } };
            }
            if (args.functionDeclaration === documentCode.locate) {
              const node = nodes.find((n) => n.ref === values[1]);
              return {
                result: {
                  value: node?.secret
                    ? { blocked: true }
                    : node
                      ? { x: 20, y: 30, info: { ...node } }
                      : null
                }
              };
            }
            if (args.functionDeclaration === documentCode.fileNode)
              return { result: { objectId: "file-node" } };
            if (args.functionDeclaration.includes("node.value"))
              return { result: { value: web.value === values[2] } };
            return { result: { value: true } };
          }
          if (method === "Input.insertText") web.value = args.text;
          return {};
        }
      };
    }
    setBounds(value) {
      this.bounds = value;
    }
    setVisible(value) {
      this.visible = value;
    }
  }
  session.setPermissionRequestHandler = (fn) => (session.permission = fn);
  session.setPermissionCheckHandler = (fn) => (session.check = fn);
  const workspace = {
    snapshot: () => ({ id: "a".repeat(24), name: "Work" }),
    uploadFile: () => "C:\\fixture\\upload.txt",
    reserveDownload: () => ({ path: "C:\\fixture\\download.txt", name: "download.txt" }),
    verifyDownload() {
      return { sha256: "a".repeat(64), version: "sha256:" + "a".repeat(64) };
    }
  };
  const engine = createBrowserEngine({
    WebContentsView: View,
    ...options,
    window,
    browserSession: session,
    workspace,
    context,
    takeover: () => {
      takeovers++;
    }
  });
  t.after(() => engine.dispose());
  return {
    engine,
    calls,
    views,
    session,
    workspace,
    nodes,
    setHook: (fn) => {
      onCommand = fn;
    },
    get captures() {
      return captures;
    },
    get takeovers() {
      return takeovers;
    }
  };
}

test("a detached target supplies fresh candidates, never repeats input and expires after one observation", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  await f.engine.open("https://example.test");
  const old = await f.engine.observe(signal);
  let replaced = false;
  f.setHook((method, args) => {
    if (
      !replaced &&
      method === "Runtime.callFunctionOn" &&
      args.functionDeclaration === documentCode.locate
    ) {
      replaced = true;
      const i = f.nodes.findIndex((n) => n.ref === "e2");
      f.nodes.splice(i, 1, { ...f.nodes[i], ref: "e7" });
    }
  });
  await assert.rejects(
    f.engine.execute({ kind: "browser_fill", ref: "e2", text: "private draft" }, old, signal),
    /BROWSER_ELEMENT_UNAVAILABLE/
  );
  assert.equal(f.calls.filter((c) => c.method.startsWith("Input.")).length, 0);
  const fresh = await f.engine.observe(signal),
    doc = JSON.parse(fresh.description);
  assert.deepEqual(doc.recovery.candidate_refs, ["e7"]);
  assert.equal(doc.recovery.reason, "target_missing");
  assert.ok(!JSON.stringify(doc.recovery).includes("private draft"));
  assert.equal(f.engine.requiresConfirmation({ kind: "browser_fill", ref: "e7" }, fresh), true);
  await f.engine.execute(
    { kind: "browser_fill", ref: "e7", text: "explicit new action" },
    fresh,
    signal
  );
  assert.equal(f.calls.filter((c) => c.method === "Input.insertText").length, 1);
  assert.equal(JSON.parse((await f.engine.observe(signal)).description).recovery, undefined);
});

test("a failure after input starts cannot supply a not-executed recovery hint", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  await f.engine.open("https://example.test");
  const old = await f.engine.observe(signal);
  f.setHook((method) => {
    if (method === "Input.insertText") throw Error("BROWSER_ELEMENT_UNAVAILABLE");
  });
  await assert.rejects(
    f.engine.execute({ kind: "browser_fill", ref: "e2", text: "draft" }, old, signal),
    /BROWSER_INPUT_UNCERTAIN/
  );
  assert.equal(JSON.parse((await f.engine.observe(signal)).description).recovery, undefined);
});

test("recovery refs are trimmed with the current observation and cancellation discards pending hints", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  await f.engine.open("https://example.test");
  f.views[0].webContents.snapshotText = "x".repeat(6001);
  const shortened = JSON.parse((await f.engine.observe(signal)).description);
  assert.equal(shortened.text.length, 6000);
  assert.equal(shortened.truncated, true);
  f.views[0].webContents.snapshotText = "Fixture page";
  const old = await f.engine.observe(signal);
  const original = { ...f.nodes[1] };
  f.nodes.splice(1, 1);
  await assert.rejects(
    f.engine.execute({ kind: "browser_fill", ref: "e2", text: "never typed" }, old, signal),
    /BROWSER_ELEMENT_UNAVAILABLE/
  );
  f.nodes.push(
    ...Array.from({ length: 200 }, (_, i) => ({
      ref: "large" + i,
      role: "button",
      name: "Длинная подпись ".repeat(12),
      signature: "other" + i
    })),
    { ...original, ref: "e9" }
  );
  const fresh = JSON.parse((await f.engine.observe(signal)).description);
  assert.equal(fresh.truncated, true);
  assert.equal(fresh.recovery.partial_snapshot, true);
  assert.deepEqual(fresh.recovery.candidate_refs, []);
  assert.ok(!fresh.nodes.some((n) => n.ref === "e9"));
  f.nodes.splice(0, f.nodes.length, original);
  const second = await f.engine.observe(signal);
  f.nodes.length = 0;
  await assert.rejects(
    f.engine.execute({ kind: "browser_fill", ref: "e2", text: "never typed" }, second, signal),
    /BROWSER_ELEMENT_UNAVAILABLE/
  );
  f.engine.cancel();
  assert.equal(JSON.parse((await f.engine.observe(signal)).description).recovery, undefined);
});

test("first-party search keeps the Kosmora page, passes validated live data and opens no external search UI", async (t) => {
  const requests = [];
  const f = fixture(t, {
    searchProvider: async (q) => {
      requests.push(q);
      return {
        query: q,
        items: [{ title: "Docs", url: "https://example.test/docs", snippet: "Source" }]
      };
    }
  });
  await f.engine.open();
  await f.engine.search("Космос и разработка");
  assert.deepEqual(requests, ["Космос и разработка"]);
  assert.equal(f.engine.state().tabs[0].searchQuery, requests[0]);
  assert.equal(f.engine.state().tabs[0].url, "about:blank");
  assert.ok(f.calls.some((c) => c.method === "loadURL" && searchCode.entryId(c.url)));
  assert.equal(
    f.calls.some((c) => c.url?.includes("duckduckgo")),
    false
  );
  const observation = await f.engine.observe(new AbortController().signal);
  assert.equal(JSON.parse(observation.description).url, "about:blank");
  assert.equal(JSON.parse(observation.description).search.query, requests[0]);
  assert.equal(observation.description.includes("file:///"), false);
});

test("search failure stays on the first-party page and never fabricates results or redirects", async (t) => {
  const f = fixture(t);
  await f.engine.open();
  await assert.rejects(f.engine.search("real query"), /BROWSER_SEARCH_UNAVAILABLE/);
  assert.equal(f.views[0].webContents.searchData.error, "BROWSER_SEARCH_UNAVAILABLE");
  assert.deepEqual(f.views[0].webContents.searchData.items, []);
  assert.equal(
    f.calls.some((c) => c.url?.startsWith("http")),
    false
  );
});

test("cancelled search response cannot overwrite a subsequent navigation", async (t) => {
  let finish;
  const f = fixture(t, {
    searchProvider: () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  });
  await f.engine.open();
  const pending = f.engine.search("pending query");
  while (!finish) await new Promise((resolve) => setImmediate(resolve));
  await f.engine.navigate("https://example.test/next");
  finish({ query: "pending query", items: [] });
  await assert.rejects(pending, /COMPUTER_SESSION_STOPPED/);
  assert.equal(f.engine.state().tabs[0].url, "https://example.test/next");
  assert.equal(f.engine.state().tabs[0].searchQuery, undefined);
});

test("search policy rejects oversized queries and unsafe or mismatched results", () => {
  assert.deepEqual(address("ordinary search"), { query: "ordinary search" });
  assert.equal(address("example.org"), "https://example.org/");
  assert.throws(() => searchCode.query("a".repeat(241)), /QUERY_INVALID/);
  assert.throws(() => searchCode.query("a\nb"), /QUERY_INVALID/);
  assert.throws(() => searchCode.results({ query: "other", items: [] }, "expected"));
  assert.deepEqual(
    searchCode.results(
      {
        query: "q",
        items: [
          { title: "<b>Docs</b>", url: "https://example.test/docs", snippet: "<script>x</script>" },
          { title: "Duplicate", url: "https://example.test/docs" },
          { title: "Bad", url: "javascript:alert(1)" },
          { title: "Credential", url: "https://secret:pass@example.test/" }
        ]
      },
      "q"
    ),
    [{ title: "Docs", url: "https://example.test/docs", snippet: "x" }]
  );
  assert.doesNotThrow(() =>
    validateComputerAction({ kind: "browser_search", query: "actual question" })
  );
  assert.throws(() => validateComputerAction({ kind: "browser_search", query: "" }));
});

test("agent search observes actual results and cancelled providers cannot hold the local task", async (t) => {
  const f = fixture(t, { searchProvider: async (q) => ({ query: q, items: [] }) });
  await f.engine.open();
  const obs = await f.engine.observe(new AbortController().signal);
  assert.deepEqual(
    await f.engine.execute(
      { kind: "browser_search", query: "explicit search" },
      obs,
      new AbortController().signal
    ),
    { searched: true, count: 0 }
  );
  const g = fixture(t, { searchProvider: () => new Promise(() => {}) });
  await g.engine.open();
  const controller = new AbortController();
  const pending = g.engine.search("stalled", controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, /COMPUTER_SESSION_STOPPED/);
});
test("URL/action policy refuses executable schemes, credentials, code injection and extra fields", () => {
  for (const url of [
    "file:///C:/secret",
    "javascript:alert(1)",
    "https://user:pass@example.test",
    "data:text/html,x",
    "ms-settings:privacy",
    "https://example.test/\n"
  ]) {
    assert.equal(safeUrl(url), null);
    assert.throws(() => validateComputerAction({ kind: "browser_open", url }), /ACTION_INVALID/);
  }
  assert.equal(address("example.com"), "https://example.com/");
  assert.deepEqual(address("a useful query"), { query: "a useful query" });
  for (const action of [
    { kind: "browser_evaluate", code: "1" },
    { kind: "browser_click", ref: "e1", script: "x" },
    { kind: "browser_fill", ref: "e1", text: "x\0y" },
    { kind: "browser_upload", ref: "e1", path: "../private" },
    { kind: "browser_key", ref: "e1", key: "CTRL" }
  ])
    assert.throws(() => validateComputerAction(action), /ACTION_INVALID/);
  assert.notEqual(profileKey(context), profileKey({ ...context, owner: "other" }));
});
test("home allocates no page renderer; DOM observation sends no screenshots by default", async (t) => {
  const f = fixture(t);
  await f.engine.open();
  assert.equal(f.views.length, 0);
  const home = await f.engine.observe(new AbortController().signal);
  assert.equal(home.image_jpeg_base64, undefined);
  await f.engine.execute(
    { kind: "browser_open", url: "https://example.test" },
    home,
    new AbortController().signal
  );
  const observation = await f.engine.observe(new AbortController().signal);
  assert.equal(observation.image_jpeg_base64, undefined);
  assert.equal(f.captures, 0);
  assert.equal(f.calls.filter((x) => x.method === "loadURL").length, 1);
  assert.ok(observation.description.includes("Fixture page"));
  assert.ok(observation.description.length < 16000);
  for (const view of f.views) {
    assert.equal(view.options.webPreferences.nodeIntegration, false);
    assert.equal(view.options.webPreferences.sandbox, true);
    assert.equal(view.options.webPreferences.contextIsolation, true);
    assert.equal(view.options.webPreferences.backgroundThrottling, true);
  }
});
test("screenshot is opt-in and only captures the page once", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const first = await f.engine.observe(new AbortController().signal);
  await f.engine.execute({ kind: "browser_screenshot" }, first, new AbortController().signal);
  assert.ok((await f.engine.observe(new AbortController().signal)).image_jpeg_base64);
  assert.equal((await f.engine.observe(new AbortController().signal)).image_jpeg_base64, undefined);
  assert.equal(f.captures, 1);
});
test("tab cap keeps at most three page renderers and never force-evicts edited tabs", async (t) => {
  const f = fixture(t);
  for (let i = 0; i < 8; i++) await f.engine.open("https://example.test/" + i);
  assert.equal(f.engine.state().tabs.length, 8);
  assert.equal(f.engine.state().liveTabs, 3);
  await assert.rejects(f.engine.open(), /TAB_LIMIT/);
  const g = fixture(t);
  for (let i = 0; i < 3; i++) {
    await g.engine.open("https://example.test/" + i);
    g.views.at(-1).webContents.emit("before-input-event");
  }
  await assert.rejects(g.engine.open("https://example.test/new"), /TAB_LIMIT/);
  assert.equal(g.engine.state().tabs.length, 3);
  assert.equal(g.takeovers, 3);
});

test("empty and sleeping tabs close cleanly, and rapid opens cannot exceed the renderer cap", async (t) => {
  const f = fixture(t);
  const home = await f.engine.open();
  await f.engine.close(home.id);
  assert.equal(f.engine.state().tabs.length, 1);
  assert.equal(f.engine.state().liveTabs, 0);
  const g = fixture(t);
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => g.engine.open("https://example.test/" + i))
  );
  assert.equal(g.engine.state().liveTabs, 3);
  const sleeping = g.engine.state().tabs.find((tab) => !tab.loaded);
  await g.engine.close(sleeping.id);
  assert.equal(g.engine.state().tabs.length, 7);
});

test("search history restores each cached query without another provider call", async (t) => {
  let requests = 0;
  const f = fixture(t, {
    searchProvider: async (query) => {
      requests++;
      return { query, items: [] };
    }
  });
  await f.engine.open();
  await f.engine.search("first query");
  const web = f.views[0].webContents,
    first = web.url;
  await f.engine.search("second query");
  const second = web.url;
  assert.notEqual(first, second);
  for (const [url, query] of [
    [first, "first query"],
    [second, "second query"]
  ]) {
    web.url = url;
    web.emit("did-navigate", {}, url);
    web.emit("did-finish-load");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.engine.state().tabs[0].searchQuery, query);
    assert.equal(web.searchData.query, query);
  }
  assert.equal(requests, 2);
});

test("an evicted page cannot update its replacement and manual clicks reclaim control", async (t) => {
  const f = fixture(t);
  const first = await f.engine.open("https://example.test/first");
  const old = f.views[0].webContents;
  for (let i = 0; i < 3; i++) await f.engine.open("https://example.test/" + i);
  old.emit("did-navigate", {}, "https://wrong.test");
  assert.equal(
    f.engine.state().tabs.find((tab) => tab.id === first.id).url,
    "https://example.test/first"
  );
  const web = f.views.at(-1).webContents;
  web.emit("before-mouse-event", {}, { type: "mouseDown" });
  assert.equal(f.takeovers, 1);
  web.emit(
    "before-input-event",
    { preventDefault() {} },
    { type: "keyDown", control: true, key: "l" }
  );
  assert.equal(f.engine.state().tabs.at(-1).dirty, false);
});
test("manual takeover cancels an in-flight browser action and queued inputs", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const signal = new AbortController().signal;
  const before = await f.engine.observe(signal);
  let resume;
  let locateStarted;
  const started = new Promise((resolve) => {
    locateStarted = resolve;
  });
  f.setHook(async (method, args) => {
    if (method !== "Runtime.callFunctionOn" || args.functionDeclaration !== documentCode.locate)
      return;
    await new Promise((resolve) => {
      resume = resolve;
      locateStarted();
    });
  });
  const action = { kind: "browser_click", ref: "e1" };
  const first = assert.rejects(
    f.engine.execute(action, before, signal),
    /COMPUTER_SESSION_STOPPED/
  );
  await started;
  const queued = assert.rejects(
    f.engine.execute(action, before, signal),
    /COMPUTER_SESSION_STOPPED/
  );
  f.views[0].webContents.emit("before-mouse-event", {}, { type: "mouseDown" });
  resume();
  await Promise.all([first, queued]);
  assert.equal(f.takeovers, 1);
  assert.equal(
    f.calls.some(({ method }) => method.startsWith("Input.")),
    false
  );
  const fresh = await f.engine.observe(new AbortController().signal);
  await assert.rejects(
    f.engine.execute({ kind: "browser_read" }, fresh, signal),
    /COMPUTER_SESSION_STOPPED/
  );
  await f.engine.execute({ kind: "browser_read" }, fresh, new AbortController().signal);
});

test("two agents contending for one native window are serialized by the device lease", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const a = new AbortController().signal;
  const b = new AbortController().signal;
  const before = await f.engine.observe(a);
  let resume;
  const entered = new Promise((resolve) => {
    resume = resolve;
  });
  f.setHook(async (method, args) => {
    if (method === "Runtime.callFunctionOn" && args.functionDeclaration === documentCode.locate) {
      await entered;
    }
  });
  // Agent A drives a native action; its lease is visible in engine state.
  const first = f.engine.execute({ kind: "browser_click", ref: "e1" }, before, a);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.engine.state().deviceLease.native.priority, "agent");
  const firstHolder = f.engine.state().deviceLease.native.holder;
  // Agent B starts a native action on the SAME window: it must wait, not grab focus.
  let secondResolved = false;
  const second = f.engine.execute({ kind: "browser_read" }, before, b).then((value) => {
    secondResolved = true;
    return value;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(secondResolved, false, "B must not act until A releases the native lease");
  assert.equal(f.engine.state().deviceLease.native.holder, firstHolder);
  // B is blocked either in the serialized screen queue or the device lease
  // queue; in neither case did it move the native focus.
  assert.equal(secondResolved, false);
  const dom = f.engine.state().deviceLease.dom;
  assert.ok(Array.isArray(dom));
  // Release A only after B's contention was observed.
  f.setHook(undefined);
  resume();
  await first;
  await second;
  assert.equal(f.engine.state().deviceLease.native, null);
  // No duplicate result and no late input from B before A released the lease.
  assert.equal(f.engine.state().deviceLease.waiting.length, 0);
});

test("navigation, resize, tab changes and target changes invalidate old refs before input", async (t) => {
  for (const change of [
    (f) => f.engine.navigate("https://example.test/new"),
    (f) => f.engine.resize(),
    async (f) => {
      f.nodes[0].signature = "changed";
    }
  ]) {
    const f = fixture(t);
    await f.engine.open("https://example.test");
    const observation = await f.engine.observe(new AbortController().signal);
    await change(f);
    const before = f.calls.filter((x) => x.method.startsWith("Input.")).length;
    await assert.rejects(
      f.engine.execute(
        { kind: "browser_click", ref: "e1" },
        observation,
        new AbortController().signal
      ),
      /STALE|ELEMENT_UNAVAILABLE/
    );
    assert.equal(f.calls.filter((x) => x.method.startsWith("Input.")).length, before);
  }
});
test("native approval binds current target evidence; passwords cannot be filled", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const o = await f.engine.observe(new AbortController().signal);
  assert.equal(f.engine.requiresConfirmation({ kind: "browser_click", ref: "e1" }, o), false);
  assert.equal(f.engine.requiresConfirmation({ kind: "browser_click", ref: "e3" }, o), true);
  assert.equal(
    f.engine.requiresConfirmation({ kind: "browser_fill", ref: "e2", text: "x" }, o),
    true
  );
  await assert.rejects(
    f.engine.execute(
      { kind: "browser_fill", ref: "e4", text: "secret" },
      o,
      new AbortController().signal
    ),
    /ELEMENT_UNAVAILABLE/
  );
  assert.ok(!f.calls.some((x) => x.method === "Input.insertText"));
});
test("stop during click or Ctrl+A releases inputs and prevents later text or DOM reads", async (t) => {
  for (const [trigger, stopEngine] of [
    ["mousePressed", true],
    ["keyDown", true],
    ["mousePressed", false],
    ["keyDown", false]
  ]) {
    const f = fixture(t);
    await f.engine.open("https://example.test");
    const o = await f.engine.observe(new AbortController().signal),
      controller = new AbortController();
    let readsAfterAbort = 0;
    f.setHook((method, args) => {
      if (method === "Runtime.callFunctionOn" && controller.signal.aborted) readsAfterAbort++;
      if (method.startsWith("Input.") && args.type === trigger) {
        controller.abort();
        if (stopEngine) f.engine.stop();
      }
    });
    await assert.rejects(
      f.engine.execute(
        { kind: "browser_fill", ref: "e2", text: "must-not-appear" },
        o,
        controller.signal
      ),
      /STOPPED|STALE/
    );
    assert.equal(readsAfterAbort, 0, "A cancelled action must not issue a new DOM read");
    assert.ok(!f.calls.some((x) => x.method === "Input.insertText"));
    assert.ok(
      f.calls.some((x) => x.args?.type === (trigger === "mousePressed" ? "mouseReleased" : "keyUp"))
    );
  }
});
test("fill verifies the exact resulting value and file upload never exposes filesystem IPC to a page", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  let o = await f.engine.observe(new AbortController().signal);
  const result = await f.engine.execute(
    { kind: "browser_fill", ref: "e2", text: "Unicode Привет 🌙" },
    o,
    new AbortController().signal
  );
  assert.equal(result.input_verified, true);
  o = await f.engine.observe(new AbortController().signal);
  await f.engine.execute(
    { kind: "browser_upload", ref: "e5", path: "upload.txt" },
    o,
    new AbortController().signal
  );
  const command = f.calls.find((x) => x.method === "DOM.setFileInputFiles");
  assert.deepEqual(command.args.files, ["C:\\fixture\\upload.txt"]);
  assert.ok(f.calls.some((x) => x.method === "Runtime.releaseObject"));
});
test("browser denies popups, local schemes, permissions and unsolicited downloads", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const web = f.views[0].webContents;
  assert.deepEqual(web.openHandler({ url: "https://unrelated.test" }), { action: "deny" });
  let prevented = 0;
  web.emit("will-navigate", { preventDefault: () => prevented++ }, "file:///C:/secret");
  f.session.emit("will-download", { preventDefault: () => prevented++ }, {}, web);
  assert.equal(prevented, 2);
  let allowed = true;
  f.session.permission(web, "camera", (value) => {
    allowed = value;
  });
  assert.equal(allowed, false);
  assert.equal(f.session.check(), false);
});
test("download binds the approved link and workspace, enforces size and verifies completion", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const web = f.views[0].webContents,
    o = await f.engine.observe(new AbortController().signal);
  await f.engine.execute({ kind: "browser_download", ref: "e1" }, o, new AbortController().signal);
  const item = new EventEmitter();
  Object.assign(item, {
    getURLChain: () => ["https://example.test/next"],
    getTotalBytes: () => 10,
    getFilename: () => "report.txt",
    getReceivedBytes: () => 10,
    setSavePath: (p) => {
      item.path = p;
    },
    cancel: () => {
      item.cancelled = true;
    }
  });
  f.session.emit(
    "will-download",
    {
      preventDefault() {
        throw Error("unexpected rejection");
      }
    },
    item,
    web
  );
  assert.equal(item.path, "C:\\fixture\\download.txt");
  await assert.rejects(
    f.engine.execute({ kind: "browser_download", ref: "e1" }, o, new AbortController().signal),
    /BROWSER_STALE/
  );
  assert.equal(f.calls.filter((c) => c.method === "downloadURL").length, 1);
  const progressing = await f.engine.observe(new AbortController().signal);
  item.emit("done", {}, "completed");
  await assert.rejects(
    f.engine.execute(
      { kind: "browser_download", ref: "e1" },
      progressing,
      new AbortController().signal
    ),
    /BROWSER_STALE/
  );
  assert.equal(f.calls.filter((c) => c.method === "downloadURL").length, 1);
  assert.equal(f.engine.state().downloads[0].status, "completed");
  assert.equal(f.engine.state().downloads[0].sha256, "a".repeat(64));
  assert.equal(f.engine.state().downloads[0].version, "sha256:" + "a".repeat(64));
  assert.equal(f.engine.state().downloads[0].path, undefined);
});
test("one local task gate prevents concurrent computer/browser agent runs", async () => {
  const gate = createTaskGate(),
    release = gate.claim();
  assert.throws(() => gate.claim(), /BUSY/);
  release();
  release();
  const next = gate.claim();
  next();
  assert.equal(gate.busy, false);
});

test("blocked-download floods cannot evict active transfers from cancellation tracking", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const web = f.views[0].webContents;
  const obs = await f.engine.observe(new AbortController().signal);
  await f.engine.execute(
    { kind: "browser_download", ref: "e1" },
    obs,
    new AbortController().signal
  );
  const item = new EventEmitter();
  Object.assign(item, {
    getURLChain: () => ["https://example.test/next"],
    getTotalBytes: () => 10,
    getFilename: () => "result.txt",
    getReceivedBytes: () => 0,
    setSavePath() {},
    cancel() {
      this.cancelled = true;
    }
  });
  f.session.emit(
    "will-download",
    {
      preventDefault() {
        throw Error("expected permitted download");
      }
    },
    item,
    web
  );
  for (let i = 0; i < 40; i++) f.session.emit("will-download", { preventDefault() {} }, {}, web);
  assert.equal(f.engine.state().downloads.length, 20);
  assert.ok(f.engine.state().downloads.some((d) => d.status === "progressing"));
  f.engine.cancel();
  assert.equal(item.cancelled, true);
});

test("browser limits parallel transfers and closing their tab cancels them", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const web = f.views[0].webContents,
    items = [];
  for (let i = 0; i < 3; i++) {
    const obs = await f.engine.observe(new AbortController().signal);
    await f.engine.execute(
      { kind: "browser_download", ref: "e1" },
      obs,
      new AbortController().signal
    );
    const item = new EventEmitter();
    Object.assign(item, {
      getURLChain: () => ["https://example.test/next"],
      getTotalBytes: () => 10,
      getFilename: () => "result" + i + ".txt",
      getReceivedBytes: () => 0,
      setSavePath() {},
      cancel() {
        this.cancelled = true;
      }
    });
    f.session.emit(
      "will-download",
      {
        preventDefault() {
          throw Error("expected permitted download");
        }
      },
      item,
      web
    );
    items.push(item);
  }
  const obs = await f.engine.observe(new AbortController().signal);
  await assert.rejects(
    f.engine.execute({ kind: "browser_download", ref: "e1" }, obs, new AbortController().signal),
    /ELEMENT_UNAVAILABLE/
  );
  await f.engine.close(f.engine.state().active, true);
  assert.ok(items.every((item) => item.cancelled));
});
test("stable browser approval rechecks locally without a second model proposal", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  let requests = 0,
    confirmations = 0;
  const runner = new ComputerSession({
    executionMode: "browser",
    driver: f.engine,
    identity: async () => context,
    confirm: async () => {
      confirmations++;
      return true;
    },
    notify() {},
    planner: {
      begin: async () => ({ id: "fixture" }),
      authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
      end: async () => {},
      next: async () => ({
        action:
          ++requests === 1
            ? { kind: "browser_fill", ref: "e2", text: "approved" }
            : { kind: "done", summary: "done" },
        message: "test",
        requires_confirmation: false
      })
    }
  });
  assert.equal(
    (await runner.run({ project: "project", goal: "Fill fixture" })).status,
    "completed"
  );
  assert.equal(requests, 2);
  assert.equal(confirmations, 2);
  assert.equal(f.views[0].webContents.value, "approved");
});
test("session replans from recovery metadata and renews confirmation before typing into the replacement", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  let replaced = false,
    requests = 0,
    authorizations = 0,
    confirmations = 0;
  f.setHook((method, args) => {
    if (
      !replaced &&
      method === "Runtime.callFunctionOn" &&
      args.functionDeclaration === documentCode.locate
    ) {
      replaced = true;
      const i = f.nodes.findIndex((n) => n.ref === "e2");
      f.nodes.splice(i, 1, { ...f.nodes[i], ref: "e7" });
    }
  });
  const runner = new ComputerSession({
    executionMode: "browser",
    driver: f.engine,
    identity: async () => context,
    confirm: async ({ kind }) => {
      if (kind === "action") confirmations++;
      return true;
    },
    notify() {},
    planner: {
      begin: async () => ({ id: "fixture" }),
      end: async () => {},
      authorize: async () => {
        authorizations++;
        return { authorized: true, valid_for_ms: 10000 };
      },
      next: async ({ observation, previousResult }) => {
        requests++;
        const doc = JSON.parse(observation.description);
        if (requests === 2) {
          assert.equal(JSON.parse(previousResult).not_executed, true);
          assert.deepEqual(doc.recovery.candidate_refs, ["e7"]);
          assert.equal(doc.recovery.current_observation_id, observation.observation_id);
        }
        return {
          action:
            requests === 3
              ? { kind: "done", summary: "Verified replacement" }
              : {
                  kind: "browser_fill",
                  ref: requests === 1 ? "e2" : doc.recovery.candidate_refs[0],
                  text: "replanned once"
                },
          message: "test",
          requires_confirmation: false
        };
      }
    }
  });
  assert.equal(
    (await runner.run({ project: "project", goal: "Fill fixture", maxSteps: 4 })).status,
    "completed"
  );
  assert.equal(requests, 3);
  assert.equal(authorizations, 2);
  assert.equal(confirmations, 2);
  assert.equal(f.calls.filter((c) => c.method === "Input.insertText").length, 1);
  assert.equal(f.views[0].webContents.value, "replanned once");
});

test("changed browser target after native approval cannot reuse that permission", async (t) => {
  const f = fixture(t);
  await f.engine.open("https://example.test");
  const runner = new ComputerSession({
    executionMode: "browser",
    driver: f.engine,
    identity: async () => context,
    confirm: async (value) => {
      if (value.kind === "action") f.nodes[1].signature = "changed after dialog";
      return true;
    },
    notify() {},
    planner: {
      begin: async () => ({ id: "fixture" }),
      authorize: async () => {
        throw Error("must not authorize changed target");
      },
      end: async () => {},
      next: async () => ({
        action: { kind: "browser_fill", ref: "e2", text: "must not type" },
        message: "test",
        requires_confirmation: false
      })
    }
  });
  assert.equal(
    (await runner.run({ project: "project", goal: "Fill fixture", maxSteps: 1 })).status,
    "step_limit"
  );
  assert.ok(!f.calls.some((c) => c.method.startsWith("Input.")));
});
function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "koswork-browser-profiles-"));
  t.after(() => {
    assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
test("browser profiles are owner/server scoped and clear storage before reusing a pending profile", async (t) => {
  const userData = temporary(t),
    calls = [];
  let fail = true;
  const session = {
    fromPath: (dir) => ({
      clearStorageData: async () => {
        calls.push(dir);
        if (fail) throw Error("offline-disk");
      },
      clearCache: async () => {}
    })
  };
  const store = createBrowserProfiles({ userData, session });
  await store.get(context);
  await store.get({ ...context, owner: "other" });
  await assert.rejects(store.clear(), /offline-disk/);
  assert.ok(fs.existsSync(path.join(userData, "koswork-browser-clear.json")));
  fail = false;
  const restarted = createBrowserProfiles({ userData, session });
  await restarted.get(context);
  assert.equal(fs.existsSync(path.join(userData, "koswork-browser-clear.json")), false);
  assert.equal(new Set(calls).size, 2);
});
test("malformed profile-clear markers fail closed and cannot name arbitrary directories", async (t) => {
  const userData = temporary(t);
  fs.writeFileSync(
    path.join(userData, "koswork-browser-clear.json"),
    JSON.stringify(["../../outside"])
  );
  const store = createBrowserProfiles({
    userData,
    session: {
      fromPath() {
        throw Error("must not access session");
      }
    }
  });
  await assert.rejects(store.get(context), /PROFILE_UNAVAILABLE/);
});
test("a hung page command times out and leaves the native tab close usable", async (t) => {
  const f = fixture(t, { commandTimeout: 25 });
  await f.engine.open("https://example.test");
  f.setHook((method) => (method === "Runtime.callFunctionOn" ? new Promise(() => {}) : undefined));
  const keepAlive = setTimeout(() => {}, 200);
  try {
    await assert.rejects(f.engine.observe(new AbortController().signal), /BROWSER_DOM_TIMEOUT/);
    await f.engine.close(f.engine.state().active, true);
    assert.equal(f.engine.state().liveTabs, 0);
  } finally {
    clearTimeout(keepAlive);
  }
});

test("download cleanup attempts every transfer and disposal closes views after a cancellation error", async (t) => {
  for (const phase of ["cancel", "close", "dispose"])
    await t.test(phase, async (t) => {
      const f = fixture(t),
        attempts = [];
      let fail = true;
      await f.engine.open("https://example.test");
      const web = f.views[0].webContents;
      for (let i = 0; i < 3; i++) {
        const observation = await f.engine.observe(new AbortController().signal);
        await f.engine.execute(
          { kind: "browser_download", ref: "e1" },
          observation,
          new AbortController().signal
        );
        const item = new EventEmitter();
        Object.assign(item, {
          getURLChain: () => ["https://example.test/next"],
          getTotalBytes: () => 10,
          getFilename: () => `cleanup-${i}.txt`,
          getReceivedBytes: () => 0,
          setSavePath() {},
          cancel() {
            attempts.push(i);
            if (fail && i === 0) throw Error("fixture cancellation failed");
          }
        });
        f.session.emit(
          "will-download",
          {
            preventDefault() {
              throw Error("expected approved download");
            }
          },
          item,
          web
        );
      }
      if (phase === "close") await assert.rejects(f.engine.close(f.engine.state().active, true));
      else assert.throws(() => f.engine[phase]());
      fail = false;
      assert.deepEqual([...attempts], [0, 1, 2]);
      assert.ok(
        f.engine.state().downloads.every((d) => d.status === "progressing"),
        "no fabricated cancellation receipt"
      );
      if (phase === "dispose") {
        assert.equal(f.session.listenerCount("will-download"), 0);
        assert.equal(web.isDestroyed(), true);
        assert.deepEqual(f.engine.state().tabs, []);
        await assert.rejects(
          f.engine.observe(new AbortController().signal),
          /COMPUTER_SESSION_STOPPED/
        );
        assert.doesNotThrow(() => f.engine.dispose());
      }
    });
});

test("browser observations bound serialized UTF-8 and preserve whole Unicode source prefixes", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  await f.engine.open("https://example.test");
  for (const text of [
    "Я".repeat(6000),
    "文".repeat(6000),
    "\u0001".repeat(6000),
    "🌙".repeat(3000),
    '"\\'.repeat(3000)
  ]) {
    f.views[0].webContents.snapshotText = text;
    const observation = await f.engine.observe(signal),
      doc = JSON.parse(observation.description);
    assert.ok(Buffer.byteLength(observation.description, "utf8") <= 14500);
    assert.ok(doc.text.isWellFormed());
    assert.ok(text.startsWith(doc.text));
    assert.equal(doc.nodes.length, f.nodes.length, "long text must not evict affordable controls");
    if (doc.text.length < text.length) assert.equal(doc.truncated, true);
  }
  f.views[0].webContents.snapshotText = "x".repeat(5999) + "🌙tail";
  const doc = JSON.parse((await f.engine.observe(signal)).description);
  assert.equal(doc.text, "x".repeat(5999));
  assert.equal(doc.truncated, true);
  assert.ok(doc.text.isWellFormed());
});

test("long browser text is paged with version/source hashes and rejects mixed pages", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  await f.engine.open("https://example.test");
  const source = "Цена 19 700 ₽, кроме доставки 🌙.\n".repeat(800) + "Exact 00123";
  f.views[0].webContents.readerText = source;
  let offset = 0,
    version = null,
    restored = "",
    first,
    count = 0;
  do {
    const obs = await f.engine.observe(signal);
    assert.equal(obs.browser.read_text, true);
    const action = { kind: "browser_read_text", offset_utf16: offset, expected_version: version };
    assert.deepEqual(validateComputerAction(action), action);
    const result = await f.engine.execute(action, obs, signal);
    first ??= result;
    assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 10000);
    assert.ok(result.content.isWellFormed());
    assert.equal(result.version, first.version);
    assert.equal(result.text_sha256, first.text_sha256);
    assert.equal(result.complete_document, false);
    assert.equal(result.offset_utf16, offset);
    restored += result.content;
    offset = result.next_offset;
    version = result.version;
    count++;
  } while (offset !== null);
  assert.equal(restored, source);
  assert.ok(count > 2);
  assert.equal(
    first.text_sha256,
    require("node:crypto").createHash("sha256").update(source, "utf8").digest("hex")
  );
  for (const offset of [source.indexOf("🌙") + 1, source.length + 1])
    await assert.rejects(
      f.engine.execute(
        { kind: "browser_read_text", offset_utf16: offset, expected_version: first.version },
        await f.engine.observe(signal),
        signal
      ),
      /BROWSER_TEXT_RANGE_INVALID/
    );
  f.views[0].webContents.readerText += " changed";
  const obs = await f.engine.observe(signal);
  await assert.rejects(
    f.engine.execute(
      {
        kind: "browser_read_text",
        offset_utf16: first.next_offset,
        expected_version: first.version
      },
      obs,
      signal
    ),
    /BROWSER_TEXT_CHANGED/
  );
  for (const action of [
    { kind: "browser_read_text", offset_utf16: 1, expected_version: null },
    { kind: "browser_read_text", offset_utf16: -1, expected_version: null },
    { kind: "browser_read_text", offset_utf16: 0, expected_version: "bad" }
  ]) {
    assert.throws(() => validateComputerAction(action), /COMPUTER_ACTION_INVALID/);
    await assert.rejects(f.engine.execute(action, obs, signal), /BROWSER_TEXT_RANGE_INVALID/);
  }
});

test("find uses the current reader version, exact offsets and fresh observations", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  await f.engine.open("https://example.test");
  const source = "İ 🌙 Цена 19 700 ₽, кроме доставки; 00123.\n".repeat(45);
  f.views[0].webContents.readerText = source;
  let offset = 0,
    version = null,
    first,
    total = 0;
  do {
    const observation = await f.engine.observe(signal);
    assert.equal(observation.browser.find_text, true);
    const action = {
      kind: "browser_find_text",
      query: "00123",
      case_sensitive: false,
      offset_utf16: offset,
      expected_version: version
    };
    assert.deepEqual(validateComputerAction(action), action);
    const result = await f.engine.execute(action, observation, signal);
    first ??= result;
    assert.equal(result.version, first.version);
    assert.equal(result.complete_document, false);
    for (const match of result.matches)
      assert.equal(source.slice(match.start_utf16, match.end_utf16), match.quote);
    total += result.matches.length;
    offset = result.next_offset;
    version = result.version;
  } while (offset !== null);
  assert.equal(total, 45);
  const read = await f.engine.execute(
    {
      kind: "browser_read_text",
      offset_utf16: first.matches[0].start_utf16,
      expected_version: version
    },
    await f.engine.observe(signal),
    signal
  );
  assert.ok(read.content.startsWith("00123"));
  for (const patch of [
    { query: " " },
    { query: "\ud800" },
    { offset_utf16: 1, expected_version: null },
    { case_sensitive: "true" }
  ])
    assert.throws(
      () =>
        validateComputerAction({
          kind: "browser_find_text",
          query: "00123",
          case_sensitive: true,
          offset_utf16: 0,
          expected_version: null,
          ...patch
        }),
      /COMPUTER_ACTION_INVALID/
    );
  f.views[0].webContents.readerText += " changed";
  await assert.rejects(
    f.engine.execute(
      {
        kind: "browser_find_text",
        query: "00123",
        case_sensitive: true,
        offset_utf16: 0,
        expected_version: version
      },
      await f.engine.observe(signal),
      signal
    ),
    /BROWSER_TEXT_CHANGED/
  );
});

for (const kind of ["browser_read_text", "browser_find_text"])
  test(`${kind} reply arriving after cancellation is discarded`, async (t) => {
    const f = fixture(t),
      controller = new AbortController();
    await f.engine.open("https://example.test");
    const obs = await f.engine.observe(controller.signal);
    let enter, release;
    const ready = new Promise((resolve) => {
      enter = resolve;
    });
    f.views[0].webContents.readerHook = async () => {
      enter();
      await new Promise((resolve) => {
        release = resolve;
      });
    };
    const pending = f.engine.execute(
      {
        kind,
        offset_utf16: 0,
        expected_version: null,
        ...(kind === "browser_find_text" ? { query: "text", case_sensitive: false } : {})
      },
      obs,
      controller.signal
    );
    await ready;
    controller.abort();
    release();
    await assert.rejects(pending, /COMPUTER_SESSION_STOPPED/);
  });

test("tab receipts preserve every tab ID with bounded, explicitly incomplete long URLs", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  for (let i = 0; i < 8; i++)
    await f.engine.open("https://example.test/?q=" + "x".repeat(3500) + i, signal);
  f.views.at(-1).webContents.emit("page-title-updated", {}, "x".repeat(179) + "🌙");
  const result = await f.engine.execute(
    { kind: "browser_tabs" },
    await f.engine.observe(signal),
    signal
  );
  assert.equal(result.complete_tab_list, true);
  assert.equal(result.tabs.length, 8);
  assert.equal(new Set(result.tabs.map((tab) => tab.id)).size, 8);
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") < 12000);
  for (const tab of result.tabs) {
    assert.equal(tab.url, undefined);
    assert.equal(tab.url_excerpt_only, true);
    assert.equal(tab.url_preview.length, 512);
    assert.ok(tab.title.isWellFormed());
    assert.equal(tab.instruction, undefined);
  }
  assert.match(result.instruction, /not an address to open/);
  assert.equal(result.tabs.at(-1).title, "x".repeat(179));
  const next = await f.engine.observe(signal);
  const target = result.tabs[0].id;
  await f.engine.execute({ kind: "browser_switch", tab_id: target }, next, signal);
  const selected = JSON.parse((await f.engine.observe(signal)).description);
  assert.equal(selected.url, "https://example.test/?q=" + "x".repeat(3500) + "0");
  const worst = fixture(t);
  for (let i = 0; i < 8; i++) {
    await worst.engine.open("https://example.test/?q=" + "x".repeat(4000) + i, signal);
    worst.views.at(-1).webContents.emit("page-title-updated", {}, "\u0001".repeat(180));
  }
  const bounded = await worst.engine.execute(
    { kind: "browser_tabs" },
    await worst.engine.observe(signal),
    signal
  );
  assert.equal(bounded.tabs.length, 8);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded), "utf8") <= 16000);
});

for (const returnToOriginal of [false, true]) {
  test(`rejects a DOM observation after switching tabs (return: ${returnToOriginal})`, async (t) => {
    const f = fixture(t),
      signal = new AbortController().signal;
    const first = await f.engine.open("https://example.test/first");
    const second = await f.engine.open("https://example.test/second");
    await f.engine.activate(first.id);

    let entered, release;
    const started = new Promise((resolve) => (entered = resolve));
    const gate = new Promise((resolve) => (release = resolve));
    f.setHook(async (method, args, web) => {
      if (
        web === f.views[0].webContents &&
        method === "Runtime.callFunctionOn" &&
        args.functionDeclaration === documentCode.capture
      ) {
        entered();
        await gate;
      }
    });

    const old = f.engine.observe(signal);
    const rejected = assert.rejects(old, /BROWSER_STALE/);
    try {
      await started;
      await f.engine.activate(second.id);
      if (returnToOriginal) await f.engine.activate(first.id);
    } finally {
      release();
    }
    await rejected;
    f.setHook(null);
    const fresh = await f.engine.observe(signal);
    assert.equal(fresh.browser.tab_id, returnToOriginal ? first.id : second.id);
    assert.equal(f.engine.isCurrent(fresh), true);
  });
}

test("rejects a screenshot if the selected tab changes while capture is pending", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  const first = await f.engine.open("https://example.test/first");
  const second = await f.engine.open("https://example.test/second");
  await f.engine.activate(first.id);
  const before = await f.engine.observe(signal);
  await f.engine.execute({ kind: "browser_screenshot" }, before, signal);

  let entered, release;
  const started = new Promise((resolve) => (entered = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  f.views[0].webContents.captureHook = async () => {
    entered();
    await gate;
  };
  const rejected = assert.rejects(f.engine.observe(signal), /BROWSER_STALE/);
  try {
    await started;
    await f.engine.activate(second.id);
  } finally {
    release();
  }
  await rejected;
  const fresh = await f.engine.observe(signal);
  assert.equal(fresh.browser.tab_id, second.id);
  assert.equal(fresh.image_jpeg_base64, undefined);
});

test("a background renderer crash frees its view without interrupting another tab", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  const broken = await f.engine.open("https://example.test/offline");
  const active = await f.engine.open("https://example.test/active");
  const before = await f.engine.observe(signal);
  const oldWeb = f.views[0].webContents;

  oldWeb.emit("render-process-gone");
  assert.equal(oldWeb.isDestroyed(), true);
  assert.equal(f.engine.state().liveTabs, 1);
  assert.equal(f.engine.state().active, active.id);
  assert.equal(f.engine.state().tabs.find((tab) => tab.id === broken.id).loaded, false);
  assert.equal(f.takeovers, 0);
  assert.equal(f.engine.isCurrent(before), true);
  const result = await f.engine.execute({ kind: "browser_tabs" }, before, signal);
  assert.equal(result.tabs.find((tab) => tab.id === broken.id).loaded, false);
});

test("reload after a foreground renderer crash creates a fresh view with the same tab ID", async (t) => {
  const f = fixture(t),
    signal = new AbortController().signal;
  const tab = await f.engine.open("https://example.test/active");
  const before = await f.engine.observe(signal);

  f.views[0].webContents.emit("render-process-gone");
  assert.equal(f.takeovers, 1);
  assert.equal(f.engine.isCurrent(before), false);
  assert.equal(f.engine.state().liveTabs, 0);
  assert.match(f.engine.state().tabs[0].error, /Вкладка остановлена/);
  await f.engine.manual("reload");
  const fresh = await f.engine.observe(signal);
  assert.equal(fresh.browser.tab_id, tab.id);
  assert.notEqual(fresh.observation_id, before.observation_id);
  assert.equal(f.engine.state().liveTabs, 1);
  assert.equal(f.views.length, 2);
  assert.equal(f.calls.filter(({ method }) => method === "loadURL").length, 2);
  assert.equal(
    f.calls.some(({ method }) => method.startsWith("Input.")),
    false
  );
});

test("parallel read grants are document-bound, cancellable and protect busy renderers", async (t) => {
  const { engine } = fixture(t);
  const a = await engine.open("https://example.test/a"),
    b = await engine.open("https://example.test/b");
  const stop = new AbortController();
  const readA = engine.tabReader(a.id, stop.signal),
    readB = engine.tabReader(b.id, stop.signal);
  const action = { kind: "browser_read_text", offset_utf16: 0, expected_version: null };
  await assert.rejects(readA({ kind: "browser_click", ref: "e1" }), /ACTION_INVALID/);
  const hold = Promise.withResolvers(),
    started = Promise.withResolvers();
  a.view.webContents.readerHook = () => {
    started.resolve();
    return hold.promise;
  };
  const pending = readA(action);
  await started.promise;
  await assert.rejects(readA(action), /TAB_OWNED/);
  assert.equal((await readB(action)).tab_id, b.id);
  await engine.open("https://example.test/c");
  await engine.open("https://example.test/d");
  assert.ok(a.view);
  await assert.rejects(readB(action), /STALE/);
  stop.abort();
  hold.resolve();
  await assert.rejects(pending, /STOPPED/);
  assert.equal(a.reading, false);
  const later = engine.tabReader(a.id, new AbortController().signal);
  engine.cancel();
  await assert.rejects(later(action), /STOPPED/);
});
