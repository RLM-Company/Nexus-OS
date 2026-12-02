"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { normalizeServerOrigin } = require("./connection-policy.cjs");
const { writeAtomicJson } = require("./desktop-state.cjs");

const MAX_FILE = 8192;
// Includes the client request deadline in addition to the API's 30-minute grant.
const KEEP_MS = 35 * 60_000;
const unavailable = () => Error("COMPUTER_SESSION_RECOVERY_UNAVAILABLE");

function createComputerSessionRecovery(profile, { codec, now = Date.now }) {
  const directory = path.join(profile, "computer-session-recovery-v1");
  function checkDirectory() {
    try {
      if (!fs.lstatSync(directory).isDirectory()) throw unavailable();
    } catch (error) {
      if (error.code !== "ENOENT") throw unavailable();
    }
  }
  function target({ owner, origin }) {
    checkDirectory();
    if (typeof owner !== "string" || !/^[^\s\u0000-\u001f\u007f]{1,128}$/u.test(owner))
      throw unavailable();
    if (normalizeServerOrigin(origin) !== origin) throw unavailable();
    return path.join(
      directory,
      createHash("sha256")
        .update(origin + "\0" + owner)
        .digest("hex") + ".json"
    );
  }
  function validate(record, { owner, origin }) {
    if (
      record?.version !== 1 ||
      record.owner !== owner ||
      record.origin !== origin ||
      typeof record.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(record.id) ||
      typeof record.token !== "string" ||
      !/^[a-zA-Z0-9_-]{43}$/.test(record.token) ||
      typeof record.project !== "string" ||
      !/^[a-zA-Z0-9_-]{1,160}$/.test(record.project) ||
      !Number.isSafeInteger(record.savedAt)
    )
      throw unavailable();
    return record;
  }
  function read(context) {
    try {
      const file = target(context);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.size > MAX_FILE) throw unavailable();
      const { sealed } = JSON.parse(fs.readFileSync(file, "utf8"));
      if (typeof sealed !== "string") throw unavailable();
      const record = validate(JSON.parse(codec.open(sealed)), context);
      if (now() - record.savedAt <= KEEP_MS) return record;
      fs.rmSync(file);
      return null;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw unavailable();
    }
  }
  return {
    read,
    save(session, project) {
      try {
        const { id, token, owner, origin } = session;
        const record = validate(
          { version: 1, id, token, owner, origin, project, savedAt: now() },
          session
        );
        const sealed = codec.seal(JSON.stringify(record));
        if (typeof sealed !== "string" || Buffer.byteLength(sealed) > MAX_FILE / 2)
          throw unavailable();
        writeAtomicJson(target(session), { sealed });
      } catch {
        throw unavailable();
      }
    },
    clear(context, id) {
      if (read(context)?.id === id) fs.rmSync(target(context), { force: true });
    },
    clearAll() {
      checkDirectory();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

module.exports = { createComputerSessionRecovery };
