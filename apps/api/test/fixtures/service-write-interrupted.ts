import { openDatabase } from "@cosmora/db";
import type { Scope } from "../../src/integrations/oauth-store.js";
import { ServiceAccountStore, ServiceGrantCipher } from "../../src/integrations/oauth-store.js";
import { ServiceAccounts } from "../../src/integrations/oauth-runtime.js";
import { ServiceWriteOperations } from "../../src/integrations/service-write-operations.js";

const [path, ownerId, projectId, id, version] = process.argv.slice(2);
if (!path || !ownerId || !projectId || !id || !version) throw Error("Missing test arguments");
const db = openDatabase(path);
const store = new ServiceAccountStore(
  db.sqlite,
  new ServiceGrantCipher(new Uint8Array(32).fill(9))
);
const scope: Scope = { ownerId, projectId, service: "gmail" };
const provider: typeof fetch = (url, init) => {
  if (
    !(url instanceof URL) ||
    url.hostname !== "gmail.googleapis.com" ||
    new Headers(init?.headers).get("authorization") !== "Bearer synthetic-token"
  )
    throw Error("Unexpected synthetic provider request");
  if (init?.method !== "POST")
    return Promise.resolve(Response.json({ id: "item_123", labelIds: [] }));
  if (
    url.pathname !== "/gmail/v1/users/me/messages/item_123/modify" ||
    init.body !== '{"addLabelIds":["STARRED"]}'
  )
    throw Error("Unexpected fixture mutation");
  // The provider observes the effect and intentionally leaves its response open.
  process.send?.({ value: true, writes: 1 });
  return new Promise(() => undefined);
};

const keepAlive = setInterval(() => undefined, 1000);
try {
  const operation = new ServiceWriteOperations(
    new ServiceAccounts(store, [], "https://kosmora.example", provider)
  );
  await operation.confirm(scope, id, Number(version));
} finally {
  clearInterval(keepAlive);
  db.close();
}
