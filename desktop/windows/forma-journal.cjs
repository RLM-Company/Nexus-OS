"use strict";
const fs = require("node:fs"),
  path = require("node:path");
const { randomUUID } = require("node:crypto");
const { hash } = require("./forma-local.cjs");
function createFormaJournal({ directory, seal, open }) {
  const target = (namespace, scope) =>
    path.join(directory, hash(namespace + "\0" + scope) + ".sealed");
  return {
    read(namespace, scope) {
      const file = target(namespace, scope);
      if (!fs.existsSync(file)) return null;
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || stat.size > 4000000) throw Error("FORMA_JOURNAL_INVALID");
      const value = JSON.parse(open(fs.readFileSync(file, "utf8")));
      if (
        value?.format !== "kosmora.forma.agent.v1" ||
        !/^[a-f0-9-]{36}$/i.test(value.id) ||
        typeof value.goal !== "string" ||
        value.goal.length > 4000
      )
        throw Error("FORMA_JOURNAL_INVALID");
      return value;
    },
    write(namespace, scope, value) {
      const text = JSON.stringify(value);
      if (Buffer.byteLength(text) > 2500000) throw Error("FORMA_JOURNAL_FULL");
      fs.mkdirSync(directory, { recursive: true });
      const file = target(namespace, scope),
        temp = file + "." + randomUUID() + ".tmp";
      fs.writeFileSync(temp, seal(text), { mode: 0o600 });
      fs.renameSync(temp, file);
    },
    clearAll() {
      if (fs.existsSync(directory))
        for (const name of fs.readdirSync(directory))
          if (/^[a-f0-9]{64}\.sealed$/.test(name)) fs.unlinkSync(path.join(directory, name));
    }
  };
}
module.exports = { createFormaJournal };
