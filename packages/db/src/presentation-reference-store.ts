import { createHash, randomUUID } from "node:crypto";
import {
  isValidChatAttachments,
  type ChatImageAttachment
} from "@cosmora/contracts/chat-attachments";
import type { DatabaseSync } from "node:sqlite";
import { PresentationError, PresentationStore } from "./presentation-store.js";

export type PresentationReference = {
  id: string;
  presentation_id: string;
  name: string;
  mime: "image/png" | "image/jpeg";
  sha256: string;
  size_bytes: number;
  created_at: string;
};

const columns = "id,presentation_id,name,mime,sha256,size_bytes,created_at";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export class PresentationReferenceStore {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  put(owner: string, presentationId: string, image: ChatImageAttachment): PresentationReference {
    if (!isValidChatAttachments([image])) throw new PresentationError("INVALID_DECK");
    const bytes = Buffer.from(image.data_base64, "base64");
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
      new PresentationStore(this.sql).get(owner, presentationId);
      const existing = this.sql
        .prepare(
          `SELECT ${columns} FROM presentation_references WHERE owner_id=? AND presentation_id=? AND sha256=?`
        )
        .get(owner, presentationId, sha) as PresentationReference | undefined;
      if (existing) {
        this.read(owner, existing.id);
        this.sql.exec("COMMIT");
        return existing;
      }
      const count = this.sql
        .prepare(
          "SELECT COUNT(*) AS n FROM presentation_references WHERE owner_id=? AND presentation_id=?"
        )
        .get(owner, presentationId)!;
      const total = this.sql
        .prepare(
          "SELECT COALESCE(SUM(size_bytes),0) AS n FROM presentation_references WHERE owner_id=?"
        )
        .get(owner)!;
      if (Number(count.n) >= 12 || Number(total.n) + bytes.length > 64_000_000)
        throw new PresentationError("LIMIT_EXCEEDED");
      const id = randomUUID();
      this.sql
        .prepare(
          "INSERT INTO presentation_references(id,owner_id,presentation_id,name,mime,sha256,size_bytes,bytes,created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        )
        .run(
          id,
          owner,
          presentationId,
          image.name,
          image.media_type,
          sha,
          bytes.length,
          bytes,
          this.now()
        );
      const { reference } = this.read(owner, id);
      this.sql.exec("COMMIT");
      return reference;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }

  listOwner(owner: string): PresentationReference[] {
    return this.sql
      .prepare(
        `SELECT ${columns} FROM presentation_references WHERE owner_id=? ORDER BY created_at,id`
      )
      .all(owner) as unknown as PresentationReference[];
  }

  list(owner: string, presentationId: string): PresentationReference[] {
    new PresentationStore(this.sql).get(owner, presentationId);
    return this.listOwner(owner).filter(
      (reference) => reference.presentation_id === presentationId
    );
  }

  read(owner: string, id: string): { reference: PresentationReference; bytes: Buffer } {
    const row = this.sql
      .prepare(`SELECT ${columns},bytes FROM presentation_references WHERE owner_id=? AND id=?`)
      .get(owner, id) as (PresentationReference & { bytes: Uint8Array }) | undefined;
    if (!row) throw new PresentationError("NOT_FOUND");
    const { bytes, ...reference } = row;
    const data = Buffer.from(bytes);
    if (data.length !== reference.size_bytes || hash(data) !== reference.sha256)
      throw new PresentationError("INVALID_DECK");
    return { reference, bytes: data };
  }
}
