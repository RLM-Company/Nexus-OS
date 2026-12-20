"use strict";
const { spawn } = require("node:child_process");
const path = require("node:path");
const { runtime } = require("./voice-wake.cjs");

function createDialog({ notify, launch = spawn, resolve = runtime, timeout = 15 * 60_000 }) {
  let session = null;
  function close(reason = "off") {
    const s = session;
    if (!s) return;
    session = null;
    clearTimeout(s.expiry);
    clearTimeout(s.watch);
    s.child.stdin.destroy();
    s.child.kill();
    notify({ kind: reason });
  }
  function mode(value) {
    const s = session;
    if (!s?.ready || !["listen", "pause", "interrupt"].includes(value)) return false;
    if (s.mode === value) return true;
    clearTimeout(s.watch);
    s.mode = value;
    s.child.stdin.write(JSON.stringify([++s.turn, value]) + "\n");
    if (value !== "pause")
      s.watch = setTimeout(() => {
        if (session === s) close("timeout");
      }, 65000);
    return true;
  }
  function start() {
    const files = resolve();
    if (session || !files) return false;
    const child = launch(
      files.exe,
      ["-I", "-X", "utf8", path.join(path.dirname(files.helper), "voice-dialog.py"), files.model],
      { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }
    );
    const s = (session = { child, ready: false, mode: "pause", turn: 0 });
    const fail = () => {
      if (session === s) close("error");
    };
    s.expiry = setTimeout(() => {
      if (session === s) close("timeout");
    }, timeout);
    s.watch = setTimeout(fail, 20000);
    child.once("error", fail);
    child.once("exit", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      if (session !== s) return;
      buffer += chunk;
      if (buffer.length > 8192) return fail();
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (session !== s) return;
        let event;
        try {
          event = JSON.parse(line);
        } catch {
          return fail();
        }
        if (!Array.isArray(event) || event.length !== 3) return fail();
        const [turn, kind, text] = event;
        if (!Number.isSafeInteger(turn) || turn < 0 || turn > s.turn) return fail();
        if (!s.ready) {
          if (kind !== "ready" || turn !== 0 || text !== "") return fail();
          clearTimeout(s.watch);
          s.ready = true;
          notify({ kind: "ready" });
          continue;
        }
        if (turn !== s.turn || s.mode === "pause") continue;
        const prior = s.mode;
        clearTimeout(s.watch);
        s.mode = "pause";
        if (kind === "timeout") return close("timeout");
        if (kind === "interrupt" && prior === "interrupt" && text === "") notify({ kind });
        else if (
          kind === "text" &&
          prior === "listen" &&
          typeof text === "string" &&
          text.trim() &&
          text.length <= 2000 &&
          !/\p{Cc}/u.test(text)
        )
          notify({ kind, text: text.trim() });
        else return fail();
      }
    });
    return true;
  }
  return { start, close, mode, active: () => !!session };
}
module.exports = { createDialog };
