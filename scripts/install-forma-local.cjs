#!/usr/bin/env node
"use strict";
const path = require("node:path");
const { installRuntime, verifyRuntime } = require("../desktop/windows/forma-local.cjs");
if (process.argv[2] !== "--install") {
  console.error("Explicit installation required: node scripts/install-forma-local.cjs --install");
  process.exitCode = 2;
} else if (!process.env.APPDATA) {
  console.error(
    "Use the Kosmora Windows app to prepare Forma, or specify an APPDATA directory for this installer."
  );
  process.exitCode = 2;
} else {
  const root = path.join(
    process.env.APPDATA,
    "Kosmora",
    "tools",
    "forma-0.4.5",
    "node_modules",
    "forma-3d"
  );
  installRuntime(root)
    .then(() => {
      if (!verifyRuntime(root)) throw Error("FORMA_RUNTIME_CHANGED");
      console.log(
        "Forma 0.4.5 ready. Local standalone tool, GPL-3.0-or-later; see " +
          path.join(root, "LICENSE")
      );
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
