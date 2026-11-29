"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { runNativeOfficeAcceptance } = require("../browser/native-acceptance.cjs");

test("packaged office fixture completes its work session and independently reads both DOCX files", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "native-office-cycle-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codec = {
    seal: (value) => Buffer.from(value).toString("base64"),
    open: (value) => Buffer.from(value, "base64").toString("utf8")
  };
  await runNativeOfficeAcceptance({ root, origin: "http://127.0.0.1:3100", codec });
});
