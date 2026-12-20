"use strict";
const path = require("node:path");
const fs = require("node:fs");
const { spawn } = require("node:child_process");

function voiceDirectory(dir) {
  return path.basename(dir) === "app.asar" ? dir + ".unpacked" : dir;
}
function runtime(home = process.env.KOSMORA_VOICE_HOME) {
  if (!home || !path.isAbsolute(home)) return null;
  const exe = path.join(home, ".venv", "Scripts", "python.exe");
  const model = path.join(home, "vosk-model-small-ru-0.22");
  const helper = path.join(voiceDirectory(__dirname), "voice-wake.py");
  if (![exe, helper, path.join(model, "am", "final.mdl")].every((f) => fs.existsSync(f)))
    return null;
  return { exe, model, helper };
}
function valid(name) {
  return (
    typeof name === "string" &&
    name.length >= 2 &&
    name.length <= 32 &&
    /^[а-яё]+(?:[ -][а-яё]+){0,2}$/iu.test(name)
  );
}
// No audio or free-form transcript crosses the process boundary.
function createWake({ notify, launch = spawn, resolve = runtime, timeout = 30 * 60_000 }) {
  let current = null;
  function stop(signal = "off") {
    const child = current;
    if (!child) return;
    current = null;
    clearTimeout(child.deadline);
    clearTimeout(child.followup);
    child.stdin.destroy();
    child.kill();
    notify(signal);
  }
  function start(name) {
    if (current || !valid(name)) return false;
    const files = resolve();
    if (!files) return false;
    const child = launch(files.exe, ["-I", "-X", "utf8", files.helper, files.model], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"]
    });
    current = child;
    let prompted = false;
    let buffer = "",
      ready = false;
    const fail = () => {
      if (current === child) stop("error");
    };
    child.once("error", fail);
    child.once("exit", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.stdout.on("data", (chunk) => {
      if (current !== child) return;
      buffer += chunk.toString("ascii");
      if (buffer.length > 128) return fail();
      const events = buffer.split("\n");
      buffer = events.pop();
      for (const line of events) {
        if (current !== child) return;
        const msg = line.trim();
        if (!ready && msg === "ready") {
          ready = true;
          notify("ready");
        } else if (ready && !prompted && msg === "prompt") {
          prompted = true;
          clearTimeout(child.followup);
          child.followup = setTimeout(() => {
            if (current === child) stop("timeout");
          }, 9000);
          notify("prompt");
        } else if (
          ready &&
          ([
            "wake",
            "clock",
            "date",
            "help",
            "remaining",
            "cancel",
            "timer-60",
            "timer-120",
            "timer-300",
            "timer-600",
            "timer-900",
            "timer-1800",
            "timer-3600"
          ].includes(msg) ||
            (prompted && msg === "timeout"))
        )
          stop(msg);
        else return fail();
      }
    });
    child.deadline = setTimeout(() => {
      if (current === child) stop("off");
    }, timeout);
    child.stdin.write(JSON.stringify(name) + "\n");
    return true;
  }
  return { start, stop, active: () => !!current };
}
module.exports = { createWake, runtime, valid, voiceDirectory };
