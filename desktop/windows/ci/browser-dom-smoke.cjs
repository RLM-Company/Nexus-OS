"use strict";
// Development/CI only: fresh headless Chromium, loopback fixture, temporary files.
// This adapter exercises our actual CDP engine without opening the owner's desktop.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  http = require("node:http"),
  { EventEmitter } = require("node:events"),
  { pathToFileURL } = require("node:url");
const { chromium } = require(
  path.resolve(__dirname, "../../../apps/web/node_modules/@playwright/test")
);
const { createBrowserEngine } = require("../browser/engine.cjs"),
  { ComputerSession } = require("../computer-session.cjs");
async function run() {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "koswork-browser-dom-"));
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {})
  });
  let engine,
    received = "",
    submissions = 0;
  const otherServer = http.createServer((_request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    response.end("<!doctype html><button>Forbidden other-origin control</button>");
  });
  await new Promise((resolve) => otherServer.listen(0, "127.0.0.1", resolve));
  const server = http.createServer((request, response) => {
    response.setHeader("content-type", "text/html; charset=utf-8");
    if (["/worker-a", "/worker-b"].includes(request.url)) {
      response.end("<h1>" + request.url + "</h1><input value='original'>");
      return;
    }
    if (request.url === "/deep") {
      response.end(`<!doctype html><body style="margin:20px"><h1>Complex fixture</h1>
        <div id="host"></div><div id="closed"></div>
        <form id="mutable-form" action="/first-destination"><button>Protected submit</button></form>
        <form id="key-form" onsubmit="event.preventDefault();window.keySubmits=(window.keySubmits||0)+1"><input aria-label="Keyboard query"><button>Keyboard submit</button></form>
        <iframe id="embedded" title="Embedded editor" src="/same-frame" style="display:block;width:700px;height:310px;border:4px solid"></iframe>
        <iframe title="Other site" src="http://127.0.0.1:${otherServer.address().port}/" style="width:300px;height:90px"></iframe>
        <script>
          const root=document.querySelector('#host').attachShadow({mode:'open'});
          root.innerHTML='<label>Shadow Query <input id="shadow-query"></label><button type="button" id="shadow-save">Save shadow</button><input type="password" value="hidden-shadow-secret">';
          window.shadowClicks=0;root.querySelector('button').onclick=()=>{window.shadowClicks++;const el=document.createElement('div');el.setAttribute('role','alert');el.textContent='Saved shadow result';root.append(el);};
          document.querySelector('#closed').attachShadow({mode:'closed'}).innerHTML='<button>Closed root control</button>';
        </script></body>`);
      return;
    }
    if (request.url?.startsWith("/same-frame")) {
      response.end(`<!doctype html><body style="margin:10px"><div id="frame-host"></div>
        <iframe title="Nested control" src="/nested-frame" style="display:block;width:500px;height:120px;border:3px solid"></iframe>
        <script>document.querySelector('#frame-host').attachShadow({mode:'open'}).innerHTML='<label>Frame Query <input></label><input type="password" value="hidden-frame-secret">';</script></body>`);
      return;
    }
    if (request.url === "/nested-frame") {
      response.end(
        '<!doctype html><body style="margin:12px"><button type="button" onclick="window.clicked=(window.clicked||0)+1">Nested save</button></body>'
      );
      return;
    }
    if (request.url === "/other-frame") {
      response.end("<!doctype html><button>Forbidden other-origin control</button>");
      return;
    }
    if (request.url === "/send") {
      let body = "";
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        submissions++;
        received = new URLSearchParams(body).get("query") || "";
        // Make navigation latency explicit: a requested click is not a committed response.
        setTimeout(
          () =>
            response.end(
              "<input name='captcha' value='private-challenge'><h1>RESULT RECEIVED</h1><p>Local fixture completed.</p>"
            ),
          250
        );
      });
      return;
    }
    response.end(
      '<!doctype html><html><head><title>Koswork local fixture</title></head><body style="font:18px system-ui;padding:60px"><h1>Local browser task</h1><form method="post" action="/send"><label>Query <input name="query" id="query"></label><label>Password <input type="password" value="do-not-observe-this-password"></label><label>Attachment <input type="file" id="attachment"></label><button>Submit fixture</button></form></body></html>'
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/";
  try {
    const context = await browser.newContext({ viewport: { width: 960, height: 740 } }),
      views = [];
    class View {
      constructor() {
        views.push(this);
        const web = (this.webContents = new EventEmitter());
        web.loading = false;
        web.destroyed = false;
        web.ready = (async () => {
          web.page = await context.newPage();
          web.cdp = await context.newCDPSession(web.page);
          web.page.on("framenavigated", (frame) => {
            if (frame === web.page.mainFrame()) web.emit("did-navigate", {}, frame.url());
          });
          web.page.on("load", () => web.emit("did-finish-load"));
        })();
        web.isDestroyed = () => web.destroyed;
        web.getURL = () => web.page?.url() || "about:blank";
        web.isLoading = () => web.loading;
        web.isCurrentlyAudible = () => false;
        web.setWindowOpenHandler = () => {};
        web.close = () => {
          web.destroyed = true;
          void web.page?.close();
        };
        web.loadURL = async (target) => {
          web.loading = true;
          try {
            await web.ready;
            await web.page.goto(target, { waitUntil: "domcontentloaded" });
          } finally {
            web.loading = false;
          }
        };
        web.debugger = {
          isAttached: () => true,
          attach() {},
          sendCommand: async (method, args) => {
            await web.ready;
            return web.cdp.send(method, args);
          }
        };
      }
      setBounds() {}
      setVisible() {}
    }
    const session = new EventEmitter();
    session.setPermissionRequestHandler = () => {};
    session.setPermissionCheckHandler = () => {};
    const window = {
      isDestroyed: () => false,
      getContentSize: () => [1280, 840],
      contentView: { addChildView() {}, removeChildView() {} }
    };
    const file = path.join(temporary, "fixture.txt");
    fs.writeFileSync(file, "Only a generated fixture file.");
    const workspace = {
      snapshot: () => ({ id: "a".repeat(24), name: "Fixture" }),
      uploadFile: () => file,
      cancel() {}
    };
    engine = createBrowserEngine({
      WebContentsView: View,
      window,
      browserSession: session,
      workspace,
      context: { owner: "fixture", origin: "https://example.test" },
      searchProvider: async (query) => ({
        query,
        items: [
          { title: "Koswork local fixture", url, snippet: "Generated local source — fixture only." }
        ]
      })
    });
    await engine.open();
    const trace = [];
    let stage = "open",
      sourceScreenshots = 0,
      providerCalls = 0;
    let paused = Promise.withResolvers();
    const runner = new ComputerSession({
      allowHumanResume: true,
      executionMode: "browser",
      driver: engine,
      identity: async () => ({ owner: "fixture", origin: "https://example.test" }),
      confirm: async () => true,
      notify(event) {
        if (event.phase === "awaiting_user") paused.resolve(true);
      },
      planner: {
        begin: async () => ({ id: "fixture-session" }),
        authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
        end: async () => {},
        next: async ({ observation, previousResult }) => {
          providerCalls++;
          if (observation.image_jpeg_base64) sourceScreenshots++;
          assert.ok(!observation.description.includes("do-not-observe-this-password"));
          const doc = JSON.parse(observation.description),
            previous = previousResult ? JSON.parse(previousResult) : {};
          let action;
          if (doc.text.includes("RESULT RECEIVED"))
            action = { kind: "done", summary: "Local browser form verified" };
          else if (stage === "open") {
            action = { kind: "browser_open", url };
            stage = "fill";
          } else {
            if (previous.input_verified) stage = "upload";
            if (previous.attached) stage = "submit";
            if (stage === "await-submit") {
              action = { kind: "wait", milliseconds: 100 };
            } else {
              const node = doc.nodes.find((n) =>
                stage === "upload"
                  ? n.upload
                  : stage === "fill"
                    ? n.name === "Query"
                    : n.name === "Submit fixture"
              );
              action = !node
                ? { kind: "wait", milliseconds: 100 }
                : stage === "fill"
                  ? { kind: "browser_fill", ref: node.ref, text: "Koswork Привет 🌙" }
                  : stage === "upload"
                    ? { kind: "browser_upload", ref: node.ref, path: "fixture.txt" }
                    : { kind: "browser_click", ref: node.ref };
              if (action.kind === "browser_click") stage = "await-submit";
            }
          }
          trace.push({
            stage,
            action: action.kind,
            previous,
            labels: doc.nodes.map((n) => ({ ref: n.ref, name: n.name, upload: n.upload })),
            url: doc.url
          });
          return { action, message: "Fixture only", requires_confirmation: false };
        }
      }
    });
    const pendingRun = runner.run({
      project: "project",
      goal: "Complete the generated loopback form with its generated fixture attachment",
      maxSteps: 20
    });
    const waitForPause = async () => {
      assert.equal(await Promise.race([paused.promise, pendingRun]), true);
      paused = Promise.withResolvers();
    };
    await waitForPause();
    const callsAtPause = providerCalls;
    assert.equal(runner.resume(), true);
    await waitForPause();
    assert.equal(providerCalls, callsAtPause);
    const resultPage = views.findLast((v) => !v.webContents.isDestroyed()).webContents.page;
    await resultPage.locator("input[name=captcha]").evaluate((el) => el.remove());
    engine.takeControl();
    assert.equal(runner.resume(), true);
    const result = await pendingRun;
    assert.equal(providerCalls, callsAtPause + 1);
    if (result.status !== "completed") process.stderr.write(JSON.stringify(trace) + "\n");
    assert.equal(result.status, "completed");
    assert.equal(received, "Koswork Привет 🌙");
    assert.equal(submissions, 1, "a delayed navigation must never cause duplicate form submission");
    assert.equal(sourceScreenshots, 0);
    await engine.search("Koswork browser test");
    const searchObservation = await engine.observe(new AbortController().signal);
    const searchDocument = JSON.parse(searchObservation.description);
    assert.equal(searchDocument.search.query, "Koswork browser test");
    assert.equal(searchDocument.url, "about:blank");
    assert.equal(searchObservation.description.includes("file:///"), false);
    const searchLink = searchDocument.nodes.find((n) => n.role === "a" && n.href === url);
    assert.ok(searchLink, "first-party search exposes the actual source link to agents");
    const searchView = views.findLast((v) => !v.webContents.isDestroyed());
    assert.equal(
      await searchView.webContents.page.locator("#query").innerText(),
      "Koswork browser test"
    );
    if (process.env.KOSWORK_SEARCH_SCREENSHOT) {
      const target = path.resolve(process.env.KOSWORK_SEARCH_SCREENSHOT);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      await searchView.webContents.page.screenshot({ path: target });
    }
    await engine.execute(
      { kind: "browser_click", ref: searchLink.ref },
      searchObservation,
      new AbortController().signal
    );
    await searchView.webContents.page.waitForURL(url);
    assert.ok(
      (await searchView.webContents.page.locator("h1").innerText()).includes("Local browser task")
    );
    await engine.search("Earlier search");
    await engine.search("Later search");
    await searchView.webContents.page.goBack({ waitUntil: "load" });
    await searchView.webContents.page
      .locator("#query")
      .filter({ hasText: "Earlier search" })
      .waitFor();
    await searchView.webContents.page.goForward({ waitUntil: "load" });
    await searchView.webContents.page
      .locator("#query")
      .filter({ hasText: "Later search" })
      .waitFor();
    // Exercise the actual engine on open roots, nested same-origin frames and
    // rerendered/occluded controls. Playwright only sets up/asserts fixtures;
    // browser actions under test are dispatched through our CDP engine.
    const abort = new AbortController().signal;
    await engine.open(url + "deep");
    const deepView = views.findLast((v) => !v.webContents.isDestroyed());
    await deepView.webContents.ready;
    const page = deepView.webContents.page;
    await page.locator("#shadow-query").waitFor();
    await page
      .frameLocator('iframe[title="Other site"]')
      .getByText("Forbidden other-origin control")
      .waitFor();
    await page.frameLocator("#embedded").locator("input").first().waitFor();
    await page.frameLocator("#embedded").frameLocator("iframe").getByText("Nested save").waitFor();
    const observeDeep = async () => {
      const observation = await engine.observe(abort);
      return { observation, doc: JSON.parse(observation.description) };
    };
    let deep = await observeDeep();
    for (const forbidden of [
      "hidden-shadow-secret",
      "hidden-frame-secret",
      "Closed root control",
      "Forbidden other-origin control"
    ])
      assert.equal(deep.observation.description.includes(forbidden), false, forbidden);
    assert.ok(deep.doc.skipped_frames >= 1);
    await page.evaluate(() =>
      document.body.prepend(Object.assign(document.createElement("input"), { name: "captcha" }))
    );
    await assert.rejects(
      engine.execute(
        { kind: "browser_click", ref: deep.doc.nodes[0].ref },
        deep.observation,
        abort
      ),
      /BROWSER_HUMAN_REQUIRED/
    );
    await page.locator("input[name=captcha]").evaluate((el) => (el.hidden = true));
    await assert.rejects(
      engine.execute(
        { kind: "browser_click", ref: deep.doc.nodes[0].ref },
        deep.observation,
        abort
      ),
      /BROWSER_STALE/
    );
    deep = await observeDeep();
    const protectedSubmit = deep.doc.nodes.find((n) => n.name === "Protected submit");
    assert.ok(protectedSubmit);
    await page.locator("#mutable-form").evaluate((e) => (e.action = "/other-destination"));
    await assert.rejects(
      engine.execute({ kind: "browser_click", ref: protectedSubmit.ref }, deep.observation, abort),
      /BROWSER_ELEMENT_UNAVAILABLE/
    );
    assert.equal(
      page.url(),
      url + "deep",
      "a changed form destination cannot reuse the observed target"
    );
    for (const label of ["Shadow Query", "Frame Query"]) {
      deep = await observeDeep();
      const node = deep.doc.nodes.find((n) => n.name === label);
      assert.ok(node, label);
      assert.ok(node.scope.includes("shadow:"));
      const receipt = await engine.execute(
        { kind: "browser_fill", ref: node.ref, text: label + " Космора" },
        deep.observation,
        abort
      );
      assert.equal(receipt.input_verified, true);
      deep = await observeDeep();
      assert.equal(deep.doc.transition.input_verified_at_action, true);
      assert.equal(deep.doc.transition.goal_verified, false);
    }
    deep = await observeDeep();
    const save = deep.doc.nodes.find((n) => n.name === "Save shadow");
    await engine.execute({ kind: "browser_click", ref: save.ref }, deep.observation, abort);
    deep = await observeDeep();
    assert.deepEqual(deep.doc.transition.new_notice_roles, ["alert"]);
    assert.equal(await page.evaluate(() => window.shadowClicks), 1);
    const stale = deep.doc.nodes.find((n) => n.name === "Save shadow");
    await page.evaluate(() => {
      const old = document.querySelector("#host").shadowRoot.querySelector("button");
      const replacement = old.cloneNode(true);
      replacement.onclick = () => window.shadowClicks++;
      old.replaceWith(replacement);
    });
    await assert.rejects(
      engine.execute({ kind: "browser_click", ref: stale.ref }, deep.observation, abort),
      /BROWSER_ELEMENT_UNAVAILABLE/
    );
    assert.equal(
      await page.evaluate(() => window.shadowClicks),
      1,
      "a detached ref must not be retargeted/retried"
    );
    deep = await observeDeep();
    assert.notEqual(deep.doc.nodes.find((n) => n.name === "Save shadow").ref, stale.ref);
    const replacementRef = deep.doc.nodes.find((n) => n.name === "Save shadow").ref;
    assert.deepEqual(deep.doc.recovery.candidate_refs, [replacementRef]);
    assert.equal(deep.doc.recovery.requires_new_action, true);
    assert.equal(deep.doc.recovery.reason, "target_missing");
    assert.equal(
      await page.evaluate(() => window.shadowClicks),
      1,
      "a recovery hint itself has no input effect"
    );
    await engine.execute({ kind: "browser_click", ref: replacementRef }, deep.observation, abort);
    assert.equal(
      await page.evaluate(() => window.shadowClicks),
      2,
      "the explicitly replanned replacement is clicked once"
    );
    deep = await observeDeep();
    assert.equal(deep.doc.recovery, undefined, "failure metadata is one-shot");
    const keyButton = deep.doc.nodes.find((n) => n.name === "Keyboard submit");
    await engine.execute(
      { kind: "browser_key", ref: keyButton.ref, key: "ENTER" },
      deep.observation,
      abort
    );
    assert.equal(
      await page.evaluate(() => window.keySubmits),
      1,
      "Enter must not pre-click and submit twice"
    );
    deep = await observeDeep();
    const hijackTarget = deep.doc.nodes.find((n) => n.name === "Shadow Query");
    await page.evaluate(() => {
      const root = document.querySelector("#host").shadowRoot,
        other = document.createElement("input");
      other.id = "hijacked";
      other.value = "untouched";
      root.append(other);
      root.querySelector("#shadow-query").onfocus = () => other.focus();
    });
    await assert.rejects(
      engine.execute(
        { kind: "browser_fill", ref: hijackTarget.ref, text: "must not leak" },
        deep.observation,
        abort
      ),
      /BROWSER_INPUT_UNCERTAIN/
    );
    assert.equal(
      await page.locator("#hijacked").inputValue(),
      "untouched",
      "focus theft must stop text insertion"
    );
    assert.equal(await page.locator("#shadow-query").inputValue(), "Shadow Query Космора");
    await page.locator("#shadow-query").evaluate((e) => (e.onfocus = null));
    deep = await observeDeep();
    const nested = deep.doc.nodes.find((n) => n.name === "Nested save");
    assert.ok(nested.scope.includes("frame:"));
    await engine.execute({ kind: "browser_click", ref: nested.ref }, deep.observation, abort);
    assert.equal(
      await page
        .frameLocator("#embedded")
        .frameLocator("iframe")
        .locator("button")
        .evaluate((e) => e.ownerDocument.defaultView.clicked),
      1
    );
    deep = await observeDeep();
    const frameInput = deep.doc.nodes.find((n) => n.name === "Frame Query");
    await page.evaluate(() => {
      const e = document.createElement("div");
      e.id = "occluder";
      e.style = "position:fixed;inset:0;background:white;z-index:99999";
      document.body.append(e);
    });
    await assert.rejects(
      engine.execute(
        { kind: "browser_fill", ref: frameInput.ref, text: "must not type" },
        deep.observation,
        abort
      ),
      /BROWSER_ELEMENT_UNAVAILABLE/
    );
    assert.equal(
      await page.frameLocator("#embedded").locator("input").first().inputValue(),
      "Frame Query Космора"
    );
    await page.locator("#occluder").evaluate((e) => e.remove());
    deep = await observeDeep();
    const oldFrame = deep.doc.nodes.find((n) => n.name === "Frame Query");
    await page.locator("#embedded").evaluate((e) => (e.src = "/same-frame?generation=2"));
    await page.frameLocator("#embedded").locator("input").first().waitFor();
    await assert.rejects(
      engine.execute(
        { kind: "browser_fill", ref: oldFrame.ref, text: "old frame write" },
        deep.observation,
        abort
      ),
      /BROWSER_ELEMENT_UNAVAILABLE/
    );
    await page.locator("#embedded").evaluate((e) => (e.style.transform = "scale(0.75)"));
    deep = await observeDeep();
    assert.equal(
      deep.doc.nodes.some((n) => n.name === "Frame Query"),
      false
    );
    // Exercise fixed capture code against actual DOM, not a synthetic text snapshot.
    for (const [source, expected] of [
      ["x".repeat(400), false],
      ["x".repeat(399) + "🌙tail", true]
    ]) {
      await page.evaluate((value) => {
        document.body.replaceChildren(
          Object.assign(document.createElement("p"), { textContent: value })
        );
        document.title = "x".repeat(179) + "🌙";
      }, source);
      const observation = await engine.observe(abort),
        doc = JSON.parse(observation.description);
      assert.equal(doc.truncated, expected);
      assert.ok(doc.text.isWellFormed());
      assert.ok(doc.title.isWellFormed());
      assert.ok(source.startsWith(doc.text));
      assert.equal(doc.text.length, expected ? 399 : 400);
      assert.ok(Buffer.byteLength(observation.description, "utf8") <= 14500);
    }
    const article = "Цена 19 700 ₽, кроме доставки 🌙.\n".repeat(700) + "Final literal 00123";
    await page.evaluate((text) => {
      document.body.replaceChildren(
        Object.assign(document.createElement("p"), { textContent: text })
      );
      const hidden = Object.assign(document.createElement("p"), {
        textContent: "hidden-reader-secret"
      });
      hidden.style.display = "none";
      const input = Object.assign(document.createElement("input"), {
        type: "password",
        value: "password-reader-secret"
      });
      const editor = Object.assign(document.createElement("p"), {
        textContent: "editable-reader-secret"
      });
      editor.contentEditable = "true";
      const frame = document.createElement("iframe");
      frame.srcdoc = "<p>frame-reader-secret</p>";
      const shadow = document.createElement("div");
      shadow.attachShadow({ mode: "open" }).innerHTML = "<p>shadow-reader-secret</p>";
      shadow.append(
        Object.assign(document.createElement("p"), { textContent: "unprojected-reader-secret" })
      );
      document.body.append(hidden, input, editor, frame, shadow);
    }, article);
    let cursor = 0,
      readerVersion = null,
      articleResult = "",
      firstExcerpt;
    do {
      const fresh = await engine.observe(abort);
      const part = await engine.execute(
        { kind: "browser_read_text", offset_utf16: cursor, expected_version: readerVersion },
        fresh,
        abort
      );
      firstExcerpt ??= part;
      assert.ok(Buffer.byteLength(JSON.stringify(part), "utf8") <= 10000);
      assert.ok(part.content.isWellFormed());
      assert.equal(part.version, firstExcerpt.version);
      assert.equal(part.skipped_frames, 1);
      assert.equal(part.skipped_shadows, 1);
      articleResult += part.content;
      readerVersion = part.version;
      cursor = part.next_offset;
    } while (cursor !== null);
    assert.equal(articleResult, article);
    assert.equal(articleResult.includes("reader-secret"), false);
    const found = await engine.execute(
      {
        kind: "browser_find_text",
        query: "00123",
        case_sensitive: true,
        offset_utf16: 0,
        expected_version: firstExcerpt.version
      },
      await engine.observe(abort),
      abort
    );
    assert.equal(found.matches.length, 1);
    assert.equal(found.matches[0].quote, "00123");
    assert.equal(found.matches[0].start_utf16, article.indexOf("00123"));
    assert.equal(found.version, firstExcerpt.version);
    const omitted = await engine.execute(
      {
        kind: "browser_find_text",
        query: "reader-secret",
        case_sensitive: false,
        offset_utf16: 0,
        expected_version: null
      },
      await engine.observe(abort),
      abort
    );
    assert.equal(omitted.matches.length, 0);
    await page
      .locator("p")
      .first()
      .evaluate((el) => {
        el.textContent += " changed";
      });
    await assert.rejects(
      engine.execute(
        {
          kind: "browser_read_text",
          offset_utf16: firstExcerpt.next_offset,
          expected_version: firstExcerpt.version
        },
        await engine.observe(abort),
        abort
      ),
      /BROWSER_TEXT_CHANGED/
    );
    await page.evaluate(() => {
      document.body.replaceChildren(
        Object.assign(document.createElement("p"), { textContent: "x".repeat(256001) })
      );
    });
    const boundedSource = await engine.execute(
      { kind: "browser_read_text", offset_utf16: 0, expected_version: null },
      await engine.observe(abort),
      abort
    );
    assert.equal(boundedSource.total_characters, 256000);
    assert.equal(boundedSource.source_truncated, true);
    assert.equal(boundedSource.complete_document, false);
    for (const tab of engine.state().tabs.slice(1)) await engine.close(tab.id, true);
    const ts = require("typescript");
    const fileName = path.resolve(__dirname, "../../../apps/api/src/stars-local-runtime.ts");
    const compiled = ts.transpileModule(fs.readFileSync(fileName, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 }
    });
    const runtimePath = path.join(temporary, "stars.mjs");
    fs.writeFileSync(runtimePath, compiled.outputText);
    const { StarsLocalRuntime } = await import(pathToFileURL(runtimePath).href);
    const readMetrics = [];
    const pair = async (urls, labels) => {
      const handles = [];
      for (const address of urls) {
        const tab = await engine.open(address);
        await tab.view.webContents.ready;
        await tab.view.webContents.page.locator("h1").first().waitFor({ timeout: 10000 });
        handles.push(tab);
      }
      const selected = engine.state().active;
      const grants = handles.map((tab, i) => ({
        mission_id: "pair",
        node_id: "node-" + i,
        agent_id: "agent-" + i,
        mission_digest: "digest-" + i,
        observation_hash: "observation-pair-" + i,
        tab_id: tab.id,
        signal: abort
      }));
      const results = [];
      const executor = engine.starsReadExecutor(grants, (id, result) => {
        results[Number(id)] = result;
      });
      const requests = grants.map((g, i) => ({
        kind: "browser",
        mission_id: g.mission_id,
        node_id: g.node_id,
        agent_id: g.agent_id,
        mission_digest: g.mission_digest,
        request_id: String(i),
        observation: {
          observation_hash: g.observation_hash,
          observed_at: new Date(Date.now() - 1000).toISOString(),
          source: "desktop-bridge",
          summary: "pair"
        },
        action: { kind: "browser_read_text", offset_utf16: 0, expected_version: null }
      }));
      await assert.rejects(
        executor.execute({ ...requests[0], agent_id: "agent-1" }),
        /INVALID_GRANT/
      );
      const rt = new StarsLocalRuntime(executor);
      const localPair = urls[0].startsWith(url);
      const first = handles[0].view.webContents.page;
      if (localPair) await first.locator("input").evaluate((el) => (el.name = "captcha"));
      const startRead = performance.now();
      const receipts = await Promise.all(requests.map((r) => rt.enqueue(r, r.mission_digest)));
      if (localPair) {
        assert.equal(receipts[0].error, "BROWSER_HUMAN_REQUIRED");
        assert.equal(results[0], undefined);
        assert.equal(receipts[1].status, "executed");
        assert.deepEqual(rt.state().awaiting_user, ["0"]);
        await first.locator("input").evaluate((el) => el.removeAttribute("name"));
        const fresh = "confirmed-observation-0";
        assert.throws(
          () => executor.renew({ ...grants[0], tab_id: handles[1].id, observation_hash: fresh }),
          /INVALID_GRANT/
        );
        executor.renew({ ...grants[0], observation_hash: fresh });
        receipts[0] = await rt.resumeRead(
          "0",
          {
            ...requests[0],
            request_id: "2",
            observation: {
              ...requests[0].observation,
              observation_hash: fresh,
              observed_at: new Date().toISOString()
            }
          },
          grants[0].mission_digest
        );
        assert.deepEqual(rt.state().awaiting_user, []);
        results[0] = results.pop();
      }
      assert.equal(results.length, 2);
      assert.ok(
        receipts.every(
          (r) => r.status === "executed" && r.evidence.text_sha256 && !r.evidence.content
        )
      );
      assert.equal(engine.state().active, selected);
      results.forEach((r, i) => {
        assert.equal(r.tab_id, handles[i].id);
        assert.ok(!r.content.includes(labels[1 - i]));
        assert.ok(r.content.replace(/\s+/g, " ").includes(labels[i]), labels[i]);
        assert.equal(new URL(r.url).hostname, new URL(urls[i]).hostname);
      });
      const duration = Math.round(performance.now() - startRead);
      const heap = await Promise.all(
        handles.map((tab) => tab.view.webContents.cdp.send("Runtime.getHeapUsage"))
      );
      readMetrics.push({
        source: localPair ? "loopback_with_pause" : "public",
        duration_ms: duration,
        js_heap_used_bytes: heap.map((h) => h.usedSize),
        live_tabs: engine.state().liveTabs
      });
      assert.ok(engine.state().liveTabs <= engine.state().maxLiveTabs);
      return handles;
    };
    const local = await pair([url + "worker-a", url + "worker-b"], ["worker-a", "worker-b"]);
    await local[0].view.webContents.page.locator("input").fill("");
    await assert.rejects(engine.close(local[0].id), /BROWSER_DIRTY_TAB/);
    for (const tab of local) await engine.close(tab.id, true);
    const publicRead = process.env.KOSWORK_PUBLIC_READ_SMOKE === "1";
    if (publicRead)
      await pair(
        ["https://www.iana.org/", "https://www.w3.org/"],
        ["Management of the DNS Root Zone", "Making the web work"]
      );
    const preview = await browser.newPage({ viewport: { width: 1280, height: 840 } });
    await preview.addInitScript(() => {
      const state = {
        tabs: [
          {
            id: "a".repeat(12),
            title: "Новая вкладка",
            url: "about:blank",
            loaded: false,
            canGoBack: true
          }
        ],
        active: "a".repeat(12),
        liveTabs: 0,
        projects: [{ id: "project", title: "Личное пространство" }],
        downloads: [],
        folder: null,
        running: false
      };
      let send;
      window.kosworkBrowser = {
        onState: (fn) => {
          send = fn;
        },
        onEvent() {},
        command: async (action, input) => {
          (window.__commands ??= []).push({ action, input });
          if (action === "new") {
            state.tabs.push({
              id: String(state.tabs.length + 1)
                .repeat(12)
                .slice(0, 12),
              title: "Новая вкладка",
              url: "about:blank"
            });
            state.active = state.tabs.at(-1).id;
            send(state);
          }
          return action === "history" ? { items: [] } : state;
        }
      };
    });
    await preview.goto(pathToFileURL(path.join(__dirname, "../browser/browser.html")).href);
    await preview.locator("#project").selectOption("project");
    assert.equal(
      await preview.evaluate(() => {
        const ids = Array.from(document.querySelectorAll("[id]")).map((e) => e.id);
        return new Set(ids).size === ids.length;
      }),
      true
    );
    await preview.locator("#back").click();
    await preview.locator("#search").fill("Local preview only");
    await preview.locator("#search").press("Enter");
    await preview.locator("#folder").click();
    const commands = await preview.evaluate(() => window.__commands || []);
    assert.ok(commands.some((c) => c.action === "back"));
    assert.ok(commands.some((c) => c.action === "navigate" && c.input === "Local preview only"));
    assert.ok(commands.some((c) => c.action === "folder"));

    assert.equal(await preview.locator("body").evaluate((e) => e.scrollWidth > innerWidth), false);
    await preview.locator("[data-goal]").first().click();
    assert.ok((await preview.locator("#goal").inputValue()).includes("страницу"));
    await preview.locator("#search").fill("");
    if (process.env.KOSWORK_BROWSER_SCREENSHOT) {
      const target = path.resolve(process.env.KOSWORK_BROWSER_SCREENSHOT);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      await preview.screenshot({ path: target });
    }
    await preview.setViewportSize({ width: 1000, height: 640 });
    assert.equal(await preview.locator("body").evaluate((e) => e.scrollWidth > innerWidth), false);
    const workPreview = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    await workPreview.addInitScript(() => {
      let vaultAccess = false;
      window.__workCommands = [];
      const exampleId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      window.kosworkBrowser = {
        onState() {},
        onEvent() {},
        command: async (name, input) => {
          window.__workCommands.push({ name, input });
          if (name === "history")
            return {
              items: [
                {
                  id: exampleId,
                  goal: "<img src=x onerror=alert(1)> accepted example",
                  status: "completed",
                  acceptedAt: 1,
                  reusable: true
                }
              ]
            };
          if (name === "reference")
            return {
              project: "project",
              goal: "Old goal",
              reference: { taskId: exampleId, revision: "a".repeat(64) }
            };
          if (name === "start") return { status: "completed", summary: "Fixture only" };
          if (name === "vault") vaultAccess = true;
          if (name === "revoke-vault") vaultAccess = false;
          return {
            tabs: [],
            projects: [
              { id: "project", title: "Fixture project" },
              { id: "other", title: "Other fixture project" }
            ],
            downloads: [],
            taskMode: "work",
            vaultAvailable: true,
            vaultAccess,
            workTask: {
              environment: "browser",
              steps: [
                {
                  title: "<script>untrusted label</script>",
                  criteria: "Inspect a source",
                  state: "running",
                  evidence: ""
                },
                {
                  title: "Save report",
                  criteria: "Verify actual file",
                  state: "pending",
                  evidence: ""
                }
              ]
            }
          };
        }
      };
    });
    await workPreview.goto(pathToFileURL(path.join(__dirname, "../browser/browser.html")).href);
    await workPreview.locator("#vault").click();
    await workPreview.locator("#revoke-vault").waitFor({ state: "visible" });
    await workPreview.locator("#revoke-vault").click();
    await workPreview.locator("#vault").waitFor({ state: "visible" });
    assert.ok(await workPreview.locator("#work-plan").isVisible());
    assert.equal(await workPreview.locator("#work-steps script").count(), 0);
    assert.ok(
      (await workPreview.locator("#work-steps").innerText()).includes(
        "<script>untrusted label</script>"
      )
    );
    assert.equal(
      await workPreview.locator("body").evaluate((e) => e.scrollWidth > innerWidth),
      false
    );
    await workPreview.locator("#history-details").evaluate((e) => {
      e.open = true;
    });
    await workPreview
      .getByRole("button", { name: "Использовать как пример", exact: true })
      .waitFor();
    assert.equal(await workPreview.locator("#history img").count(), 0);
    await workPreview.locator("#goal").fill("New explicit goal");
    await workPreview.getByRole("button", { name: "Использовать как пример", exact: true }).click();
    await workPreview
      .getByRole("button", { name: "Не использовать пример", exact: true })
      .waitFor();
    assert.equal(await workPreview.locator("#goal").inputValue(), "New explicit goal");
    await workPreview.locator("#start").click();
    await workPreview.waitForFunction(() => window.__workCommands.some((x) => x.name === "start"));
    const chosen = await workPreview.evaluate(
      () => window.__workCommands.find((x) => x.name === "start").input
    );
    assert.equal(chosen.goal, "New explicit goal");
    assert.equal(chosen.reference.taskId, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    await workPreview
      .getByRole("button", { name: "Использовать как пример", exact: true })
      .waitFor();
    await workPreview.getByRole("button", { name: "Использовать как пример", exact: true }).click();
    await workPreview
      .getByRole("button", { name: "Не использовать пример", exact: true })
      .waitFor();
    await workPreview.locator("#project").selectOption("other");
    await workPreview
      .getByRole("button", { name: "Использовать как пример", exact: true })
      .waitFor();
    assert.equal(
      await workPreview.locator("body").evaluate((e) => e.scrollWidth > innerWidth),
      false
    );
    // Real shipped renderer; command responses are fixture data, native IPC is tested separately.
    const corrections = await browser.newPage({ viewport: { width: 1000, height: 740 } });
    await corrections.addInitScript(() => {
      const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      let saved = null,
        version = "a".repeat(64);
      window.__correctionCommands = [];
      window.kosworkBrowser = {
        onState() {},
        onEvent() {},
        command: async (name, input) => {
          window.__correctionCommands.push({ name, input });
          if (name === "history")
            return {
              items: [
                {
                  id,
                  project: "project",
                  goal: "Create CSV report",
                  status: "failed",
                  correctable: true,
                  reusable: !!saved,
                  correction: saved,
                  correctionRevision: saved ? version : undefined
                }
              ]
            };
          if (name === "correction")
            return {
              taskId: id,
              project: "project",
              source_goal: "Create CSV report",
              revision: version,
              correction: saved
            };
          if (name === "save-correction") {
            if (input.revision !== version) return { error: "COMPUTER_REFERENCE_CHANGED" };
            saved = input.correction;
            version = saved.issue === "Wrong delimiter" ? "b".repeat(64) : "c".repeat(64);
            return { taskId: id, revision: version, correction: saved };
          }
          if (name === "suggest-corrections")
            return {
              items: saved
                ? [
                    {
                      taskId: id,
                      revision: version,
                      source_goal: "Create CSV report",
                      ...saved,
                      matched_terms: ["csv"]
                    }
                  ]
                : []
            };
          if (name === "reference")
            return {
              project: "project",
              goal: "Create CSV report",
              reference: { taskId: id, revision: version }
            };
          if (name === "remove-correction") {
            saved = null;
            return { removed: true };
          }
          if (name === "start") return { status: "completed", summary: "Fixture only" };
          return {
            tabs: [],
            projects: [
              { id: "project", title: "CSV project" },
              { id: "other", title: "Other project" }
            ],
            downloads: [],
            taskMode: "work"
          };
        }
      };
    });
    await corrections.goto(pathToFileURL(path.join(__dirname, "../browser/browser.html")).href);
    await corrections.locator("#history-details").evaluate((e) => {
      e.open = true;
    });
    await corrections.getByRole("button", { name: "Сохранить исправление", exact: true }).click();
    await corrections.locator("#correction-editor").waitFor({ state: "visible" });
    assert.match(await corrections.locator("#correction-source").innerText(), /CSV project/);
    await corrections.locator("#correction-issue").fill("Wrong delimiter");
    await corrections
      .locator("#correction-guidance")
      .fill("Use semicolon; <img src=x onerror=alert(1)> is literal text");
    await corrections.locator("#correction-when").fill("CSV exports");
    await corrections.locator('#correction-form button[type="submit"]').click();
    await corrections.locator("#correction-editor").waitFor({ state: "hidden" });
    await corrections.getByRole("button", { name: "Изменить исправление", exact: true }).waitFor();
    assert.equal(await corrections.locator("#history img").count(), 0);
    await corrections.locator("#goal").fill("Create a new CSV report");
    await corrections.locator("#find-corrections").click();
    await corrections
      .getByRole("button", { name: "Выбрать для этой задачи", exact: true })
      .waitFor();
    assert.match(
      await corrections.locator("#correction-matches").innerText(),
      /Совпали слова: csv/
    );
    assert.equal(await corrections.locator("#correction-matches img").count(), 0);
    await corrections.getByRole("button", { name: "Выбрать для этой задачи", exact: true }).click();
    await corrections
      .getByRole("button", { name: "Не использовать исправление", exact: true })
      .waitFor();
    assert.equal(await corrections.locator("#goal").inputValue(), "Create a new CSV report");
    await corrections.getByRole("button", { name: "Изменить исправление", exact: true }).click();
    await corrections.locator("#correction-issue").fill("Wrong delimiter, revised");
    await corrections.locator('#correction-form button[type="submit"]').click();
    await corrections
      .getByRole("button", { name: "Использовать исправление", exact: true })
      .waitFor();
    assert.equal(await corrections.locator("#correction-matches").innerText(), "");
    await corrections.locator("#find-corrections").click();
    await corrections.getByRole("button", { name: "Выбрать для этой задачи", exact: true }).click();
    await corrections
      .getByRole("button", { name: "Не использовать исправление", exact: true })
      .waitFor();
    await corrections.locator("#start").click();
    await corrections.waitForFunction(() =>
      window.__correctionCommands.some((x) => x.name === "start")
    );
    const correctionRun = await corrections.evaluate(
      () => window.__correctionCommands.find((x) => x.name === "start").input
    );
    assert.equal(correctionRun.goal, "Create a new CSV report");
    assert.equal(correctionRun.reference.revision, "c".repeat(64));
    const correctionSaves = await corrections.evaluate(() =>
      window.__correctionCommands.filter((x) => x.name === "save-correction").map((x) => x.input)
    );
    assert.equal(correctionSaves[0].revision, "a".repeat(64));
    assert.equal(correctionSaves[1].revision, "b".repeat(64));
    await corrections
      .getByRole("button", { name: "Использовать исправление", exact: true })
      .waitFor();
    await corrections.locator("#find-corrections").click();
    await corrections.getByRole("button", { name: "Выбрать для этой задачи", exact: true }).click();
    await corrections
      .getByRole("button", { name: "Не использовать исправление", exact: true })
      .waitFor();
    await corrections.locator("#project").selectOption("other");
    assert.equal(await corrections.locator("#correction-matches").innerText(), "");
    await corrections
      .getByRole("button", { name: "Использовать исправление", exact: true })
      .waitFor();
    await corrections.locator("#project").selectOption("project");
    await corrections.locator("#find-corrections").click();
    await corrections
      .getByRole("button", { name: "Выбрать для этой задачи", exact: true })
      .waitFor();
    assert.equal(
      await corrections.locator("body").evaluate((e) => e.scrollWidth > innerWidth),
      false
    );
    if (process.env.KOSWORK_CORRECTIONS_SCREENSHOT)
      await corrections.screenshot({
        path: path.resolve(process.env.KOSWORK_CORRECTIONS_SCREENSHOT)
      });
    await corrections.getByRole("button", { name: "Удалить исправление", exact: true }).click();
    await corrections.getByRole("button", { name: "Сохранить исправление", exact: true }).waitFor();
    assert.equal(
      await corrections
        .getByRole("button", { name: "Использовать исправление", exact: true })
        .count(),
      0
    );
    assert.equal(await corrections.locator("#correction-matches").innerText(), "");
    assert.match(await corrections.locator("#history").innerText(), /Ошибка/);
    process.stdout.write(
      JSON.stringify({
        status: "passed",
        engine: "real headless Chromium CDP via fixture adapter",
        model: "fixture only, no paid calls",
        verified_form: received,
        readMetrics,
        parallel_local_reads: 2,
        stars_pause_resume: true,
        public_reads: publicRead ? 2 : 0,
        form_submissions: submissions,
        challenge: "two manual resumes, no extra model step, stale click blocked",
        first_party_search:
          "actual Chromium DOM rendered a generated source and opened its link; fixture search provider only",
        search_history: "actual Chromium back/forward restored two distinct cached queries",
        steps: result.steps,
        model_steps: providerCalls,
        page_screenshots: sourceScreenshots,
        ui_viewport: "1280x840",
        owner_desktop_input: false,
        confirmed_correction_ui:
          "save/edit CAS, explicit selection with current goal, literal text, run version, project reset and deletion passed; native confirmation is covered by IPC tests",
        accepted_example_ui:
          "explicit selection, current goal preservation, reset after run/project change and literal untrusted labels passed",
        paged_text:
          "actual DOM long article readback, source/version checks and hidden/editable/frame/shadow exclusions passed",
        source_text:
          "real DOM clipping is disclosed; Unicode prefixes and serialized UTF-8 budget verified",
        deep_dom:
          "shadow fill, same-origin frame/shadow fill, nested-frame click, cross-origin/closed-root exclusion, stale ref/navigation/occlusion/transform fences passed"
      }) + "\n"
    );
  } finally {
    engine?.dispose();
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => otherServer.close(resolve));
    assert.ok(path.resolve(temporary).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
if (require.main === module)
  run().catch((error) => {
    process.stderr.write(error.stack + "\n");
    process.exitCode = 1;
  });
module.exports = { run };
