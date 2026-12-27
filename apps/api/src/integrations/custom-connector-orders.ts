import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CustomConnectorStore, CustomScope } from "./custom-connector-store.js";
import type { CustomCredentialCipher } from "./custom-connector-credentials.js";

export const orderChunk = 16_384;
const maxFile = 262_144;
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const id = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/u;
type Feed = {
  feed_id: string;
  owner_id: string;
  project_id: string;
  connector_id: string;
  revision: number;
  expires_at: number;
  secret_ciphertext: string;
};
type Entry = {
  file_id: string;
  feed_id: string;
  delivery_id: string;
  sha256: string;
  size_bytes: number;
  received: number;
  state: "receiving" | "ready" | "cancelled";
  order_id: string | null;
  line_count: number | null;
  total_kopecks: number | null;
  updated_at: number;
};
type Stored = Entry & { payload: Uint8Array };
type Part = {
  event: "order.json.v1";
  feed_id: string;
  delivery_id: string;
  source: string;
  content_type: "application/json";
  size_bytes: number;
  sha256: string;
  offset: number;
  data: string;
};
type Auth = { timestamp: unknown; signature: unknown; delivery: unknown };
const checkKeys = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((k) => Object.hasOwn(value, k));
function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
function decode(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw Error("ORDER_JSON_INVALID");
  }
}
function verifyFile(bytes: Uint8Array, sha: string) {
  if (!bytes.length || bytes.length > maxFile || digest(bytes) !== sha)
    throw Error("ORDER_CHECKSUM");
  const value = decode(bytes);
  if (
    !checkKeys(value, ["order_id", "currency", "items"]) ||
    typeof value.order_id !== "string" ||
    !id.test(value.order_id) ||
    value.currency !== "RUB" ||
    !Array.isArray(value.items) ||
    !value.items.length ||
    value.items.length > 3000
  )
    throw Error("ORDER_FORMAT");
  let total = 0;
  for (const line of value.items) {
    if (
      !checkKeys(line, ["sku", "quantity", "unit_price_kopecks"]) ||
      typeof line.sku !== "string" ||
      !id.test(line.sku) ||
      !integer(line.quantity, 1, 1_000_000) ||
      !integer(line.unit_price_kopecks, 0, 1_000_000_000)
    )
      throw Error("ORDER_FORMAT");
    total += line.quantity * line.unit_price_kopecks;
    if (!Number.isSafeInteger(total)) throw Error("ORDER_FORMAT");
  }
  // Only simple ASCII identifiers and decimal integers are allowed in v1.
  // Reject ambiguous keys/encodings without reserializing the file on export.
  if (
    Buffer.from(bytes)
      .toString("utf8")
      .replace(/[ \r\n\t]/gu, "") !== JSON.stringify(value)
  )
    throw Error("ORDER_FORMAT");
  return { order_id: value.order_id, line_count: value.items.length, total_kopecks: total };
}

function parsePart(bytes: Buffer, feed: string, source: string, delivery: unknown) {
  const raw = decode(bytes);
  if (
    !checkKeys(raw, [
      "event",
      "feed_id",
      "delivery_id",
      "source",
      "content_type",
      "size_bytes",
      "sha256",
      "offset",
      "data"
    ]) ||
    raw.event !== "order.json.v1" ||
    raw.feed_id !== feed ||
    raw.source !== source ||
    raw.content_type !== "application/json" ||
    typeof delivery !== "string" ||
    !/^dld_[a-f0-9]{24}$/u.test(delivery) ||
    raw.delivery_id !== delivery ||
    !integer(raw.size_bytes, 1, maxFile) ||
    !integer(raw.offset, 0, raw.size_bytes - 1) ||
    raw.offset % orderChunk !== 0 ||
    typeof raw.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(raw.sha256) ||
    typeof raw.data !== "string"
  )
    throw Error("ORDER_PART_INVALID");
  const chunk = Buffer.from(raw.data, "base64");
  if (
    chunk.length !== Math.min(orderChunk, raw.size_bytes - raw.offset) ||
    chunk.toString("base64") !== raw.data
  )
    throw Error("ORDER_PART_INVALID");
  return { part: raw as Part, chunk };
}

const columns =
  "file_id,feed_id,delivery_id,sha256,size_bytes,received,state,order_id,line_count,total_kopecks,updated_at";
const signedReply = (entry: Entry, duplicate: boolean) => ({
  delivery_id: entry.delivery_id,
  state: entry.state,
  received: entry.received,
  size_bytes: entry.size_bytes,
  sha256: entry.sha256,
  duplicate
});
const publicFeed = (feed: Feed) => ({
  feed_id: feed.feed_id,
  revision: feed.revision,
  expires_at: feed.expires_at
});
const scopeOf = (row: Feed) => ({ ownerId: row.owner_id, projectId: row.project_id });

export class OrderInbox {
  constructor(
    private readonly db: DatabaseSync,
    private readonly drafts: CustomConnectorStore,
    private readonly cipher: CustomCredentialCipher,
    private readonly blocked: (scope: CustomScope) => boolean,
    private readonly now = Date.now
  ) {}

  private transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private lookup(scope: CustomScope, connector: string) {
    this.drafts.assertScope(scope);
    return this.db
      .prepare(
        "SELECT * FROM kosmora_order_feeds WHERE owner_id=? AND project_id=? AND connector_id=?"
      )
      .get(scope.ownerId, scope.projectId, connector) as Feed | undefined;
  }
  private context(scope: CustomScope, connector: string, revision: number, feedId: string) {
    const current = this.drafts.read(scope, connector);
    if (current.state !== "draft" || current.revision !== revision)
      throw Error("ORDER_REVISION_CHANGED");
    return {
      ...scope,
      connectorId: connector,
      revision,
      baseUrl: current.draft.base_url,
      draftSha256: current.draft.draft_sha256,
      purpose: "order.json.v1/" + feedId
    };
  }
  private ownerFeed(scope: CustomScope, connector: string, feedId: string) {
    const row = this.lookup(scope, connector);
    if (!row || row.feed_id !== feedId) throw Error("ORDER_FEED_MISSING");
    return row;
  }
  create(scope: CustomScope, connector: string, revision: number, sha: string) {
    return this.transaction(() => {
      if (this.blocked(scope)) throw Error("ORDER_STOPPED");
      if (this.lookup(scope, connector)) throw Error("ORDER_FEED_EXISTS");
      const feedId = randomUUID();
      const context = this.context(scope, connector, revision, feedId);
      if (context.draftSha256 !== sha) throw Error("ORDER_REVISION_CHANGED");
      const secret = randomBytes(32).toString("base64url");
      const now = this.now(),
        expires = now + 86400000;
      this.db
        .prepare(
          "INSERT INTO kosmora_order_feeds(feed_id,owner_id,project_id,connector_id,revision,secret_ciphertext,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?)"
        )
        .run(
          feedId,
          scope.ownerId,
          scope.projectId,
          connector,
          revision,
          this.cipher.seal(context, { kind: "bearer", value: secret }),
          now,
          expires
        );
      return { feed_id: feedId, revision, expires_at: expires, secret };
    });
  }
  inspect(scope: CustomScope, connector: string, revision: number) {
    const row = this.lookup(scope, connector);
    this.context(scope, connector, revision, row?.feed_id ?? "");
    if (!row) return { feed: null, files: [] };
    const files = this.db
      .prepare(
        "SELECT " +
          columns +
          " FROM kosmora_order_files WHERE feed_id=? ORDER BY updated_at DESC,file_id"
      )
      .all(row.feed_id) as Entry[];
    return {
      feed: {
        ...publicFeed(row),
        expired: this.now() >= row.expires_at,
        stopped: this.blocked(scope)
      },
      files
    };
  }
  revoke(scope: CustomScope, connector: string, feedId: string) {
    return this.transaction(() => {
      this.ownerFeed(scope, connector, feedId);
      this.db.prepare("DELETE FROM kosmora_order_feeds WHERE feed_id=?").run(feedId);
      return { revoked: true };
    });
  }
  cancel(scope: CustomScope, connector: string, feedId: string, fileId: string) {
    return this.transaction(() => {
      this.ownerFeed(scope, connector, feedId);
      const result = this.db
        .prepare(
          "UPDATE kosmora_order_files SET state='cancelled',received=0,payload=X'',updated_at=? WHERE feed_id=? AND file_id=? AND state='receiving'"
        )
        .run(this.now(), feedId, fileId);
      if (!result.changes) throw Error("ORDER_CHANGED");
      return { cancelled: true };
    });
  }
  download(scope: CustomScope, connector: string, feedId: string, fileId: string) {
    const feed = this.ownerFeed(scope, connector, feedId);
    const context = this.context(scope, connector, feed.revision, feedId);
    const file = this.db
      .prepare("SELECT * FROM kosmora_order_files WHERE feed_id=? AND file_id=? AND state='ready'")
      .get(feedId, fileId) as Stored | undefined;
    if (!file) throw Error("ORDER_FILE_MISSING");
    const order = verifyFile(file.payload, file.sha256);
    if (
      order.order_id !== file.order_id ||
      order.total_kopecks !== file.total_kopecks ||
      order.line_count !== file.line_count ||
      file.size_bytes !== file.payload.length
    )
      throw Error("ORDER_CHECKSUM");
    return { file, source: context.baseUrl };
  }
  receive(feedId: string, raw: Buffer, auth: Auth) {
    const { timestamp, signature } = auth;
    if (
      !Buffer.isBuffer(raw) ||
      raw.length > 24576 ||
      typeof timestamp !== "string" ||
      !/^\d{10}$/u.test(timestamp) ||
      Math.abs(Math.floor(this.now() / 1000) - Number(timestamp)) > 300 ||
      typeof signature !== "string" ||
      !/^[a-f0-9]{64}$/u.test(signature)
    )
      throw Error("ORDER_SIGNATURE");
    const feed = this.db
      .prepare("SELECT * FROM kosmora_order_feeds WHERE feed_id=?")
      .get(feedId) as Feed | undefined;
    if (!feed || this.now() >= feed.expires_at) throw Error("ORDER_SIGNATURE");
    const scope = scopeOf(feed);
    const context = this.context(scope, feed.connector_id, feed.revision, feedId);
    const secret = this.cipher.open(context, feed.secret_ciphertext);
    const mac = createHmac("sha256", secret.value)
      .update(timestamp + ".")
      .update(raw)
      .digest();
    if (!timingSafeEqual(mac, Buffer.from(signature, "hex"))) throw Error("ORDER_SIGNATURE");
    const { part, chunk } = parsePart(raw, feedId, context.baseUrl, auth.delivery);
    return this.transaction(() => {
      // Recheck the grant and project fence after acquiring the write lock.
      const current = this.ownerFeed(scope, feed.connector_id, feedId);
      if (current.expires_at <= this.now() || this.blocked(scope)) throw Error("ORDER_STOPPED");
      return this.append(scope, feedId, part, chunk);
    });
  }
  private append(scope: CustomScope, feed: string, part: Part, chunk: Buffer) {
    const current = this.db
      .prepare("SELECT * FROM kosmora_order_files WHERE feed_id=? AND delivery_id=?")
      .get(feed, part.delivery_id) as Stored | undefined;
    const offset = current?.received ?? 0;
    if (current) {
      if (
        current.state === "cancelled" ||
        current.size_bytes !== part.size_bytes ||
        current.sha256 !== part.sha256
      )
        throw Error("ORDER_CHANGED");
      if (part.offset < offset) {
        if (!chunk.equals(current.payload.subarray(part.offset, part.offset + chunk.length)))
          throw Error("ORDER_CHANGED");
        return signedReply(current, true);
      }
    }
    if (offset !== part.offset) throw Error("ORDER_OFFSET");
    if (!current) {
      if (
        this.db
          .prepare("SELECT 1 FROM kosmora_order_files WHERE feed_id=? AND sha256=?")
          .get(feed, part.sha256)
      )
        throw Error("ORDER_DUPLICATE");
      const usage = this.db
        .prepare(
          "SELECT count(*) AS files,coalesce(sum(size_bytes),0) AS bytes FROM kosmora_order_files f JOIN kosmora_order_feeds g USING(feed_id) WHERE g.owner_id=?"
        )
        .get(scope.ownerId) as { files: number; bytes: number };
      if (usage.files >= 128 || usage.bytes + part.size_bytes > 8388608)
        throw Error("ORDER_CAPACITY");
    }
    const bytes = current ? Buffer.concat([current.payload, chunk]) : chunk;
    const order = bytes.length === part.size_bytes ? verifyFile(bytes, part.sha256) : null;
    if (
      order &&
      this.db
        .prepare("SELECT 1 FROM kosmora_order_files WHERE feed_id=? AND order_id=?")
        .get(feed, order.order_id)
    )
      throw Error("ORDER_DUPLICATE");
    const state = order ? "ready" : "receiving";
    const fileId = current?.file_id ?? randomUUID();
    this.db
      .prepare(
        "INSERT INTO kosmora_order_files(file_id,feed_id,delivery_id,sha256,size_bytes,state,received,payload,order_id,line_count,total_kopecks,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(feed_id,delivery_id) DO UPDATE SET state=excluded.state,received=excluded.received,payload=excluded.payload,order_id=excluded.order_id,line_count=excluded.line_count,total_kopecks=excluded.total_kopecks,updated_at=excluded.updated_at"
      )
      .run(
        fileId,
        feed,
        part.delivery_id,
        part.sha256,
        part.size_bytes,
        state,
        bytes.length,
        bytes,
        order?.order_id ?? null,
        order?.line_count ?? null,
        order?.total_kopecks ?? null,
        this.now()
      );
    return {
      delivery_id: part.delivery_id,
      state,
      received: bytes.length,
      size_bytes: part.size_bytes,
      sha256: part.sha256,
      duplicate: false
    };
  }
}
