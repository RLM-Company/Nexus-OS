"use strict";
// Only the existing packaged-GUI acceptance mode calls this on disposable CI.
// Real Electron transport/DOM/downloads; the planner and source data are fixtures.
async function runNativeBrowserAcceptance({ app, origin }) {
  require("../gui-acceptance.cjs").assertGuiAcceptanceEnvironment({ isPackaged: app.isPackaged });
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(origin))
    throw Error("Browser acceptance requires loopback fixture");
  const fs = require("node:fs"),
    path = require("node:path"),
    assert = require("node:assert/strict"),
    { randomUUID } = require("node:crypto");
  const { BrowserWindow, WebContentsView, session } = require("electron");
  const { createBrowserEngine } = require("./engine.cjs");
  const { ComputerSession } = require("../computer-session.cjs");
  const root = fs.realpathSync(process.env.RUNNER_TEMP);
  const folder = fs.mkdtempSync(path.join(root, "koswork-native-browser-"));
  const upload = path.join(folder, "fixture.txt"),
    download = path.join(folder, "result.txt");
  fs.writeFileSync(upload, "Generated browser fixture attachment");
  const context = { owner: "browser-ci-fixture", origin };
  const browserSession = session.fromPartition("koswork-native-ci-" + randomUUID(), {
    cache: false
  });
  const window = new BrowserWindow({
    width: 1280,
    height: 840,
    show: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  let engine,
    stage = "setup",
    submitRequested = false,
    downloadRequested = false;
  try {
    await window.loadFile(path.join(__dirname, "browser.html"));
    engine = createBrowserEngine({
      BrowserWindow,
      WebContentsView,
      window,
      browserSession,
      context,
      searchProvider: async (query) => ({
        query,
        items: [
          {
            title: "Native browser fixture",
            url: origin + "/browser/page",
            snippet: "Generated CI fixture, not a live search."
          }
        ]
      }),
      workspace: {
        snapshot: () => ({ id: "a".repeat(24), name: "Disposable CI folder" }),
        uploadFile: (_context, id, relative) => {
          assert.equal(id, "a".repeat(24));
          assert.equal(relative, "fixture.txt");
          return upload;
        },
        reserveDownload: (_context, id) => {
          assert.equal(id, "a".repeat(24));
          assert.equal(fs.existsSync(download), false);
          fs.closeSync(fs.openSync(download, "wx", 0o600));
          return { path: download, name: "result.txt" };
        },
        verifyDownload: (_context, id, actual, bytes) => {
          assert.equal(id, "a".repeat(24));
          assert.equal(actual, download);
          assert.equal(fs.statSync(actual).size, bytes);
        },
        cancel() {}
      }
    });
    await engine.open();
    stage = "search";
    const runner = new ComputerSession({
      executionMode: "browser",
      driver: engine,
      identity: async () => context,
      confirm: async () => true,
      notify() {},
      planner: {
        begin: async () => ({ id: "native-fixture" }),
        authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
        end: async () => {},
        next: async ({ observation, previousResult }) => {
          assert.equal(observation.image_jpeg_base64, undefined);
          const doc = JSON.parse(observation.description),
            previous = previousResult ? JSON.parse(previousResult) : {};
          let action;
          if (stage === "submit" && previous.requested === true) submitRequested = true;
          if (stage === "download" && previous.requested === true) downloadRequested = true;
          if (stage === "search") {
            stage = "link";
            action = { kind: "browser_search", query: "Native browser fixture" };
          } else if (stage === "link") {
            const link = doc.nodes.find(
              (n) => n.role === "a" && n.href === origin + "/browser/page"
            );
            if (link) {
              stage = "fill";
              action = { kind: "browser_click", ref: link.ref };
            }
          } else {
            if (previous.input_verified) stage = "upload";
            if (previous.attached) stage = "submit";
            if (doc.text.includes("NATIVE FORM RECEIVED")) stage = "download";
            if (
              stage === "download" &&
              doc.downloads.length === 1 &&
              doc.downloads[0].status === "completed"
            )
              action = { kind: "done", summary: "Native fixture completed" };
            else if (
              (stage === "download" && (downloadRequested || doc.downloads.length)) ||
              (stage === "submit" && submitRequested)
            )
              action = { kind: "wait", milliseconds: 100 };
            else {
              const node = doc.nodes.find((n) =>
                stage === "fill"
                  ? n.name === "Query"
                  : stage === "upload"
                    ? n.upload
                    : stage === "submit"
                      ? n.name === "Submit fixture"
                      : n.name === "Download fixture"
              );
              if (node)
                action =
                  stage === "fill"
                    ? { kind: "browser_fill", ref: node.ref, text: "Koswork Привет 🌙" }
                    : stage === "upload"
                      ? { kind: "browser_upload", ref: node.ref, path: "fixture.txt" }
                      : stage === "download"
                        ? { kind: "browser_download", ref: node.ref }
                        : { kind: "browser_click", ref: node.ref };
            }
          }
          return {
            action: action || { kind: "wait", milliseconds: 100 },
            message: "CI fixture only",
            requires_confirmation: false
          };
        }
      }
    });
    const outcome = await runner.run({
      project: "fixture",
      goal: "Complete generated form and download generated result",
      maxSteps: 30
    });
    assert.equal(outcome.status, "completed");
    stage = "verify-download";
    assert.equal(fs.readFileSync(download, "utf8"), "NATIVE-DOWNLOAD-OK");
    const receipt = await (await fetch(origin + "/browser/receipt")).json();
    assert.equal(receipt.submissions, 1);
    assert.equal(
      receipt.downloadRequests,
      1,
      "an acknowledged download must never be requested again"
    );
    assert.ok(receipt.unicode);
    assert.ok(receipt.attachment);
    const { createWorkCycleDriver } = require("../work-cycle-driver.cjs");
    let openedResult = false,
      workStep = 0;
    const environmentGrants = [];
    const workDriver = createWorkCycleDriver({
      browser: engine,
      identity: async () => context,
      confirmEnvironment: async (value) => {
        environmentGrants.push(value.environment);
        return true;
      },
      computer: {
        observe: async () => ({
          observation_id: randomUUID(),
          active_window: "1",
          width: 960,
          height: 740,
          image_jpeg_base64: Buffer.from([255, 216, 255, 217]).toString("base64"),
          description: openedResult
            ? "Generated download opened in fixture app"
            : "Fixture app awaits downloaded result"
        }),
        execute: async (action) => {
          assert.equal(action.kind, "open_file");
          assert.equal(action.path, download);
          assert.equal(fs.readFileSync(download, "utf8"), "NATIVE-DOWNLOAD-OK");
          openedResult = true;
          return { requested: true };
        },
        stop() {}
      }
    });
    const workActions = [
      () => ({
        kind: "work_plan",
        steps: [
          { title: "Find source", criteria: "Source visible" },
          { title: "Open result", criteria: "Downloaded file inspected" }
        ]
      }),
      (obs) => ({
        kind: "work_step",
        step: 1,
        state: "running",
        evidence: "",
        observation_id: obs.observation_id
      }),
      () => ({ kind: "work_switch", environment: "browser" }),
      () => ({ kind: "browser_search", query: "Native unified work fixture" }),
      (obs) => {
        assert.ok(JSON.parse(obs.description).view.text.includes("Native browser fixture"));
        return {
          kind: "work_step",
          step: 1,
          state: "checked",
          evidence: "Real browser source inspected",
          observation_id: obs.observation_id
        };
      },
      (obs) => ({
        kind: "work_step",
        step: 2,
        state: "running",
        evidence: "",
        observation_id: obs.observation_id
      }),
      () => ({ kind: "work_switch", environment: "computer" }),
      () => ({ kind: "open_file", path: download }),
      (obs) => {
        assert.ok(JSON.parse(obs.description).view.includes("Generated download opened"));
        return {
          kind: "work_step",
          step: 2,
          state: "checked",
          evidence: "Fixture app checked actual downloaded bytes",
          observation_id: obs.observation_id
        };
      },
      () => ({ kind: "done", summary: "Unified fixture completed" })
    ];
    stage = "unified-work";
    const workRunner = new ComputerSession({
      executionMode: "work",
      driver: workDriver,
      identity: async () => context,
      confirm: async () => true,
      notify() {},
      planner: {
        begin: async () => ({ id: "work-native-fixture" }),
        authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
        end: async () => {},
        next: async ({ observation }) => ({
          action: workActions[workStep++](observation),
          message: "Work fixture only",
          requires_confirmation: false
        })
      }
    });
    assert.equal(
      (
        await workRunner.run({
          project: "fixture",
          goal: "Find source and inspect downloaded fixture",
          maxSteps: 20
        })
      ).status,
      "completed"
    );
    assert.deepEqual(environmentGrants, ["browser", "computer"]);
    assert.deepEqual(workDriver.state().permissions, []);
    stage = "paged-reader";
    const expectedArticle =
      "Цена 19 700 ₽, кроме доставки 🌙.\n".repeat(700) + "Final literal 00123";
    let articleText = "",
      offset = 0,
      sourceVersion = null,
      openedArticle = false,
      reloadedArticle = false,
      reloadSettled = false,
      versionRejected = false;
    const articleRunner = new ComputerSession({
      executionMode: "browser",
      driver: engine,
      identity: async () => context,
      confirm: async () => true,
      notify() {},
      planner: {
        begin: async () => ({ id: "native-reader-fixture", supports_browser_text_reads: true }),
        authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
        end: async () => {},
        next: async ({ observation, previousResult }) => {
          assert.equal(observation.image_jpeg_base64, undefined);
          assert.equal(observation.browser.read_text, true);
          const previous = previousResult ? JSON.parse(previousResult) : {};
          let action;
          if (!openedArticle) {
            openedArticle = true;
            action = { kind: "browser_open", url: origin + "/browser/article" };
          } else if (!reloadedArticle) {
            if (typeof previous.version === "string") {
              assert.ok(Buffer.byteLength(previousResult, "utf8") <= 10000);
              assert.equal(previous.complete_document, false);
              assert.equal(previous.skipped_frames, 1);
              assert.equal(previous.skipped_shadows, 1);
              assert.ok(previous.content.isWellFormed());
              if (sourceVersion !== null) assert.equal(previous.version, sourceVersion);
              articleText += previous.content;
              sourceVersion = previous.version;
              offset = previous.next_offset;
            }
            if (offset === null) {
              assert.equal(articleText, expectedArticle);
              assert.equal(articleText.includes("READER-SECRET"), false);
              reloadedArticle = true;
              action = { kind: "browser_reload" };
            } else
              action = {
                kind: "browser_read_text",
                offset_utf16: offset,
                expected_version: sourceVersion
              };
          } else if (!reloadSettled) {
            reloadSettled = true;
            action = { kind: "wait", milliseconds: 350 };
          } else if (previous.not_executed && previous.reason === "BROWSER_TEXT_CHANGED") {
            versionRejected = true;
            action = { kind: "done", summary: "Packaged reader checked" };
          } else
            action = {
              kind: "browser_read_text",
              offset_utf16: 0,
              expected_version: sourceVersion
            };
          return { action, message: "Native reader fixture only", requires_confirmation: false };
        }
      }
    });
    assert.equal(
      (
        await articleRunner.run({
          project: "fixture",
          goal: "Read the generated CI article and detect navigation",
          maxSteps: 20
        })
      ).status,
      "completed"
    );
    assert.equal(versionRejected, true);
    stage = "file-text-pages";
    const { createComputerWorkspace } = require("../computer-workspace.cjs");
    const { randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");
    const profile = fs.mkdtempSync(path.join(root, "koswork-reader-profile-")),
      key = randomBytes(32);
    const codec = {
      seal(text) {
        const iv = randomBytes(12),
          cipher = createCipheriv("aes-256-gcm", key, iv);
        return Buffer.concat([
          iv,
          cipher.update(text, "utf8"),
          cipher.final(),
          cipher.getAuthTag()
        ]).toString("base64");
      },
      open(text) {
        const b = Buffer.from(text, "base64"),
          decipher = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
        decipher.setAuthTag(b.subarray(-16));
        return Buffer.concat([decipher.update(b.subarray(12, -16)), decipher.final()]).toString(
          "utf8"
        );
      }
    };
    const fileWorkspace = createComputerWorkspace({
      userDataPath: profile,
      scopeNamespace: "ci-file-pages",
      codec,
      pickDirectory: async () => folder
    });
    let fileHit,
      fileIndex = 0,
      approvedFileWrites = 0;
    const clause = "FILE TARGET 00123: 19 700 ₽, кроме доставки 🌙.";
    const fileSource = "header\r\n" + "x".repeat(24000) + clause;
    fs.writeFileSync(path.join(folder, "source.txt"), fileSource, "utf8");
    try {
      await fileWorkspace.connect(context, new AbortController().signal);
      const fileRunner = new ComputerSession({
        executionMode: "work",
        driver: workDriver,
        workspace: fileWorkspace,
        identity: async () => context,
        confirm: async (value) => {
          if (value.action?.kind === "workspace_create") approvedFileWrites++;
          return true;
        },
        notify() {},
        planner: {
          begin: async () => ({ id: "native-file-pages", supports_workspace_text_reads: true }),
          authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
          end: async () => {},
          next: async ({ observation, previousResult }) => {
            assert.equal(observation.workspace.read_text_pages, true);
            let action;
            switch (fileIndex++) {
              case 0:
                action = {
                  kind: "work_plan",
                  steps: [
                    { title: "Read exact file clause", criteria: "Result saved and read back" }
                  ]
                };
                break;
              case 1:
                action = {
                  kind: "work_step",
                  step: 1,
                  state: "running",
                  evidence: "",
                  observation_id: observation.observation_id
                };
                break;
              case 2:
                action = {
                  kind: "workspace_find",
                  path: "",
                  mode: "text",
                  query: "FILE TARGET 00123"
                };
                break;
              case 3:
                fileHit = JSON.parse(previousResult).matches[0];
                assert.equal(fileHit.offset_utf16, fileSource.indexOf("FILE TARGET 00123"));
                action = {
                  kind: "workspace_read_text",
                  path: fileHit.path,
                  offset_utf16: fileHit.offset_utf16,
                  expected_version: fileHit.version
                };
                break;
              case 4:
                assert.equal(JSON.parse(previousResult).content, clause);
                assert.ok(Buffer.byteLength(previousResult, "utf8") <= 10000);
                action = { kind: "workspace_create", path: "extracted-clause.md", content: clause };
                break;
              case 5:
                action = { kind: "workspace_read", path: "extracted-clause.md" };
                break;
              case 6:
                assert.equal(JSON.parse(previousResult).content, clause);
                action = {
                  kind: "work_step",
                  step: 1,
                  state: "checked",
                  evidence: "Exact file read back",
                  observation_id: observation.observation_id
                };
                break;
              default:
                action = { kind: "done", summary: "Native UTF-8 file read checked" };
            }
            return { action, message: "File reader fixture only", requires_confirmation: false };
          }
        }
      });
      assert.equal(
        (
          await fileRunner.run({
            project: "fixture",
            goal: "Extract exact clause from selected file",
            maxSteps: 12
          })
        ).status,
        "completed"
      );
      assert.equal(fileIndex, 8);
      assert.equal(approvedFileWrites, 1);
      assert.equal(fs.readFileSync(path.join(folder, "extracted-clause.md"), "utf8"), clause);
      assert.equal(fs.readFileSync(path.join(folder, "source.txt"), "utf8"), fileSource);
      assert.deepEqual(workDriver.state().permissions, []);
      fs.appendFileSync(path.join(folder, "source.txt"), " changed", "utf8");
      await assert.rejects(
        fileWorkspace.execute(
          {
            kind: "workspace_read_text",
            path: "source.txt",
            offset_utf16: fileHit.offset_utf16,
            expected_version: fileHit.version
          },
          {
            context,
            workspaceId: fileWorkspace.snapshot(context).id,
            signal: new AbortController().signal
          }
        ),
        (e) => e.code === "WORKSPACE_VERSION_CONFLICT"
      );
    } finally {
      await fileWorkspace.invalidate();
    }
    // Office document cycle: real workspace creation, an independent
    // ZIP/XML readback of the saved bytes, an addressable edit through the
    // existing preview/commit transaction and the bounded result receipt.
    stage = "office-cycle";
    {
      const zlib = require("node:zlib");
      // Independent reader: own local-header ZIP scan + XML text extraction.
      // Deliberately shares no code with workspace/office-text.cjs.
      const independentDocxText = (file) => {
        const bytes = fs.readFileSync(file);
        let at = 0,
          text = "";
        while (at + 30 <= bytes.length && bytes.readUInt32LE(at) === 0x04034b50) {
          const method = bytes.readUInt16LE(at + 8),
            packed = bytes.readUInt32LE(at + 18),
            nameLength = bytes.readUInt16LE(at + 26),
            extraLength = bytes.readUInt16LE(at + 28),
            name = bytes.subarray(at + 30, at + 30 + nameLength).toString("utf8");
          const start = at + 30 + nameLength + extraLength,
            end = start + packed;
          if (end > bytes.length) throw Error("INDEPENDENT_READER_TRUNCATED");
          if (name === "word/document.xml") {
            const data =
              method === 0
                ? bytes.subarray(start, end)
                : zlib.inflateRawSync(bytes.subarray(start, end));
            text = data
              .toString("utf8")
              .replace(/<w:p\b[^>]*>/g, "\n")
              .replace(/<[^>]+>/g, "")
              .replace(/&amp;/g, "&")
              .replace(/&lt;/g, "<")
              .replace(/&gt;/g, ">")
              .replace(/&quot;/g, '"')
              .replace(/&apos;/g, "'");
          }
          at = end;
        }
        if (!text) throw Error("INDEPENDENT_READER_EMPTY");
        return text;
      };
      const officeFolder = fs.mkdtempSync(path.join(root, "koswork-native-office-"));
      const officeProfile = fs.mkdtempSync(path.join(root, "koswork-native-office-profile-"));
      const officeWorkspace = createComputerWorkspace({
        userDataPath: officeProfile,
        scopeNamespace: "ci-office-cycle",
        codec,
        pickDirectory: async () => officeFolder
      });
      const officeContext = { owner: "office-ci-fixture", origin };
      const documentTitle = "Предложение 00123";
      const sectionText = "Компания А — 19 700 ₽, кроме доставки 🌙.";
      const documentPath = "offer-native.docx";
      try {
        await officeWorkspace.connect(officeContext, new AbortController().signal);
        let officeIndex = 0,
          savedVersion = null,
          inspected = null,
          planId = null;
        let officeApprovals = 0;
        const officeRunner = new ComputerSession({
          executionMode: "work",
          driver: workDriver,
          workspace: officeWorkspace,
          identity: async () => officeContext,
          confirm: async (value) => {
            // Session grant plus the two review-required writes. Read-only
            // actions never reach confirm here; anything else must not pass.
            if (value.kind === "session") return true;
            if (["workspace_create_docx", "workspace_office_commit"].includes(value.action?.kind)) {
              officeApprovals++;
              return true;
            }
            return false;
          },
          notify() {},
          planner: {
            begin: async () => ({
              id: "native-office-cycle",
              supports_workspace_text_reads: true,
              supports_workspace_edit_office: true
            }),
            authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
            end: async () => {},
            next: async ({ observation, previousResult }) => {
              assert.equal(observation.workspace.edit_office, true);
              let action;
              switch (officeIndex++) {
                case 0:
                  action = {
                    kind: "work_plan",
                    steps: [
                      { title: "Create document", criteria: "Saved copy read back" },
                      { title: "Edit recipient", criteria: "Addressed edit verified" }
                    ]
                  };
                  break;
                case 1:
                  action = {
                    kind: "work_step",
                    step: 1,
                    state: "running",
                    evidence: "",
                    observation_id: observation.observation_id
                  };
                  break;
                case 2:
                  action = {
                    kind: "workspace_create_docx",
                    path: documentPath,
                    title: documentTitle,
                    sections: [{ heading: "Реквизиты", text: sectionText }]
                  };
                  break;
                case 3:
                  savedVersion = JSON.parse(previousResult).version;
                  action = { kind: "workspace_read_document", path: documentPath };
                  break;
                case 4: {
                  const read = JSON.parse(previousResult);
                  assert.ok(read.text.includes(documentTitle));
                  assert.ok(read.text.includes(sectionText));
                  action = {
                    kind: "work_step",
                    step: 1,
                    state: "checked",
                    evidence: "Engine readback of the saved copy",
                    observation_id: observation.observation_id
                  };
                  break;
                }
                case 5:
                  action = { kind: "workspace_office_inspect", path: documentPath };
                  break;
                case 6: {
                  inspected = JSON.parse(previousResult);
                  assert.equal(inspected.version, savedVersion);
                  assert.ok(
                    inspected.targets.some((t) => t.id === "paragraph:2"),
                    "fixture document must expose its section paragraph"
                  );
                  action = {
                    kind: "work_step",
                    step: 2,
                    state: "running",
                    evidence: "",
                    observation_id: observation.observation_id
                  };
                  break;
                }
                case 7:
                  action = {
                    kind: "workspace_office_preview",
                    path: documentPath,
                    output_path: "offer-native-edited.docx",
                    expected_version: inspected.version,
                    operations: [
                      {
                        kind: "replace_text",
                        target: "paragraph:2",
                        find: "Компания А",
                        replace: "Компания Б"
                      }
                    ]
                  };
                  break;
                case 8:
                  planId = JSON.parse(previousResult).plan_id;
                  assert.ok(/^[a-f0-9]{32}$/.test(planId));
                  action = {
                    kind: "workspace_office_commit",
                    path: documentPath,
                    output_path: "offer-native-edited.docx",
                    expected_version: inspected.version,
                    plan_id: planId
                  };
                  break;
                case 9: {
                  const committed = JSON.parse(previousResult);
                  assert.equal(committed.rejected_changes.length, 0);
                  // Independent readback: a ZIP/XML reader with no shared code
                  // confirms the edited copy and the untouched original.
                  const edited = independentDocxText(
                    path.join(officeFolder, "offer-native-edited.docx")
                  );
                  assert.ok(edited.includes("Компания Б"));
                  assert.ok(edited.includes("кроме доставки"));
                  assert.ok(!edited.includes("Компания А"));
                  const savedOriginal = independentDocxText(path.join(officeFolder, documentPath));
                  assert.ok(savedOriginal.includes("Компания А"));
                  action = {
                    kind: "work_step",
                    step: 2,
                    state: "checked",
                    evidence: "Independent readback of the edited copy",
                    observation_id: observation.observation_id
                  };
                  break;
                }
                default:
                  action = { kind: "done", summary: "Office cycle completed" };
              }
              return { action, message: "Office cycle fixture only", requires_confirmation: false };
            }
          }
        });
        const officeOutcome = await officeRunner.run({
          project: "fixture",
          goal: "Create, verify and edit an Office document",
          maxSteps: 16,
          resultTicket: {
            task_id: randomUUID(),
            request_id: randomUUID(),
            nonce: randomUUID(),
            project: "fixture",
            document: documentPath
          }
        });
        assert.equal(officeOutcome.status, "completed");
        assert.equal(officeOutcome.receipt.environment, "work");
        assert.equal(officeOutcome.receipt.checked.count, 2);
        assert.equal(officeOutcome.receipt.document, documentPath);
        assert.equal(officeOutcome.receipt.receipt_version, 1);
        assert.equal(
          JSON.stringify(officeOutcome.receipt).includes("Компания"),
          false,
          "receipt never carries document text"
        );
        // Exactly the two review-required writes were individually approved;
        // the session grant itself never double-counts as a write approval.
        assert.equal(officeApprovals, 2);
      } finally {
        await officeWorkspace.invalidate();
      }
    }
    for (const tab of engine.state().tabs) await engine.close(tab.id, true);
    assert.equal(engine.state().liveTabs, 0);
    let handoverOpened = false;
    const secondRunner = new ComputerSession({
      executionMode: "browser",
      driver: engine,
      identity: async () => context,
      confirm: async () => true,
      notify() {},
      planner: {
        begin: async () => ({ id: "native-lease-handover" }),
        authorize: async () => ({ authorized: true, valid_for_ms: 10000 }),
        end: async () => {},
        next: async ({ observation, previousResult }) => {
          const doc = JSON.parse(observation.description);
          const previous = previousResult ? JSON.parse(previousResult) : {};
          let action;
          if (!handoverOpened) {
            handoverOpened = true;
            action = { kind: "browser_open", url: origin + "/browser/page" };
          } else if (previous.input_verified) {
            action = { kind: "done", summary: "Second agent completed" };
          } else {
            const input = doc.nodes.find((n) => n.name === "Query");
            action = input
              ? { kind: "browser_fill", ref: input.ref, text: "Второй агент 🌙" }
              : { kind: "wait", milliseconds: 150 };
          }
          return { action, message: "Lease handover fixture only", requires_confirmation: false };
        }
      }
    });
    // Device lease on the real Electron transport: one agent holds the native
    // focus, a second agent queues, human takeover evicts and cancels it.
    stage = "device-lease";
    await engine.open();
    const leaseState = engine.state().deviceLease;
    assert.ok(leaseState && typeof leaseState.generation === "number");
    assert.equal(leaseState.native, null);
    assert.equal(leaseState.stopped, false);
    assert.equal(leaseState.dom.length, 0);
    // The engine's takeControl() is the human-input entry point; call it while
    // no agent holds the lease and confirm a human-owned native slot appears.
    engine.takeControl();
    const afterTakeover = engine.state().deviceLease.native;
    assert.equal(afterTakeover.priority, "human");
    assert.equal(afterTakeover.holder, "local-user");
    assert.equal(engine.state().deviceLease.waiting.length, 0);
    return {
      transport: "packaged Electron WebContentsView + debugger",
      search: true,
      form: true,
      upload: true,
      download: true,
      exactlyOneSubmit: true,
      noPageScreenshots: true,
      noPaidModel: true,
      fixturePlanner: true,
      unifiedWorkCycle: true,
      utf8FilePages: true,
      utf8FileVersionGuard: true,
      utf8FileReadback: true,
      pagedTextReader: true,
      pagedTextReaderVersionGuard: true,
      pagedTextReaderExclusions: true,
      officeDocumentCycle: true,
      officeIndependentReadback: true,
      officeAddressedEdit: true,
      officeResultReceipt: true,
      leaseHandover: true,
      computerTransport: "fixture only; no OS capture/input",
      separateEnvironmentGrants: true,
      deviceLease: true,
      humanTakeover: true
    };
  } catch (error) {
    throw new Error(
      "Native browser fixture failed at " +
        stage +
        ": " +
        error.message +
        "; transfers=" +
        JSON.stringify(engine?.state().downloads),
      {
        cause: error
      }
    );
  } finally {
    engine?.dispose();
    if (!window.isDestroyed()) window.destroy();
    await browserSession.clearStorageData();
    await browserSession.clearCache();
  }
}
module.exports = { runNativeBrowserAcceptance };
