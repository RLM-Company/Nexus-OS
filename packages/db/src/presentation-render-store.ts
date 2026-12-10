import { createHash, randomUUID } from "node:crypto";
import { imageDimensions } from "@cosmora/contracts/chat-attachments";
import type { DatabaseSync } from "node:sqlite";
import { PresentationError, PresentationStore } from "./presentation-store.js";

export const PRESENTATION_RENDER_MAX_BYTES = 8 * 1024 * 1024;
export const PRESENTATION_RENDER_OWNER_MAX_BYTES = 256 * 1024 * 1024;
export const PRESENTATION_RENDER_OWNER_MAX_COUNT = 2000;

export type PresentationRender = {
  id: string;
  presentation_id: string;
  slide_id: string;
  source_version: number;
  mime: "image/png" | "image/jpeg";
  width: number;
  height: number;
  sha256: string;
  size_bytes: number;
  created_at: string;
};

const columns =
  "id,presentation_id,slide_id,source_version,mime,width,height,sha256,size_bytes,created_at";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** Internal persistence for normalized, trusted render output; not an upload or decoder API. */
export class PresentationRenderStore {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  put(
    owner: string,
    presentationId: string,
    slideId: string,
    expectedVersion: number,
    mime: PresentationRender["mime"],
    bytes: Uint8Array
  ): PresentationRender {
    if (
      (mime !== "image/png" && mime !== "image/jpeg") ||
      bytes.byteLength < 1 ||
      bytes.byteLength > PRESENTATION_RENDER_MAX_BYTES
    )
      throw new PresentationError("INVALID_DECK");
    const dimensions = imageDimensions(bytes, mime);
    if (
      !dimensions ||
      dimensions.width < 1 ||
      dimensions.height < 1 ||
      dimensions.width > 4096 ||
      dimensions.height > 4096 ||
      dimensions.width * dimensions.height > 8_000_000
    )
      throw new PresentationError("INVALID_DECK");
    const sha = hash(bytes);
    this.sql.exec("BEGIN IMMEDIATE");
    try {
      if (
        this.sql
          .prepare(
            "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
          )
          .get(owner)
      )
        throw new PresentationError("OWNER_DATA_FENCED");
      const deck = new PresentationStore(this.sql).get(owner, presentationId);
      if (deck.version !== expectedVersion) throw new PresentationError("CONFLICT");
      if (!deck.slides.some((slide) => slide.id === slideId))
        throw new PresentationError("NOT_FOUND");
      const existing = this.sql
        .prepare(
          `SELECT ${columns} FROM presentation_renders WHERE owner_id=? AND presentation_id=? AND slide_id=? AND source_version=? AND sha256=?`
        )
        .get(owner, presentationId, slideId, expectedVersion, sha) as
        PresentationRender | undefined;
      if (existing) {
        this.read(owner, existing.id);
        this.sql.exec("COMMIT");
        return existing;
      }
      const usage = this.sql
        .prepare(
          "SELECT COUNT(*) AS n,COALESCE(SUM(size_bytes),0) AS bytes FROM presentation_renders WHERE owner_id=?"
        )
        .get(owner)!;
      if (
        Number(usage.n) >= PRESENTATION_RENDER_OWNER_MAX_COUNT ||
        Number(usage.bytes) + bytes.byteLength > PRESENTATION_RENDER_OWNER_MAX_BYTES
      )
        throw new PresentationError("LIMIT_EXCEEDED");
      const id = randomUUID();
      this.sql
        .prepare(
          "INSERT INTO presentation_renders(id,owner_id,presentation_id,slide_id,source_version,mime,width,height,sha256,size_bytes,bytes,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
        )
        .run(
          id,
          owner,
          presentationId,
          slideId,
          expectedVersion,
          mime,
          dimensions.width,
          dimensions.height,
          sha,
          bytes.byteLength,
          bytes,
          this.now()
        );
      const { render } = this.read(owner, id);
      this.sql.exec("COMMIT");
      return render;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  listOwner(owner: string): PresentationRender[] {
    return this.sql
      .prepare(
        `SELECT ${columns} FROM presentation_renders WHERE owner_id=? ORDER BY created_at,id`
      )
      .all(owner) as unknown as PresentationRender[];
  }

  read(owner: string, id: string): { render: PresentationRender; bytes: Buffer } {
    const row = this.sql
      .prepare(`SELECT ${columns},bytes FROM presentation_renders WHERE owner_id=? AND id=?`)
      .get(owner, id) as (PresentationRender & { bytes: Uint8Array }) | undefined;
    if (!row) throw new PresentationError("NOT_FOUND");
    const { bytes, ...render } = row;
    const data = Buffer.from(bytes);
    if (data.byteLength !== render.size_bytes || hash(data) !== render.sha256)
      throw new PresentationError("INVALID_DECK");
    return { render, bytes: data };
  }
}
