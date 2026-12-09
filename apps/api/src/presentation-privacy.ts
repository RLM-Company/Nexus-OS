/* eslint-disable @typescript-eslint/require-await -- PrivacyAdapter is asynchronous; fenced SQLite operations finish synchronously and errors must remain promise rejections. */
import { Readable } from "node:stream";
import {
  PresentationError,
  PresentationReferenceStore,
  PresentationRenderStore,
  type PresentationRender
} from "@cosmora/db";
import type { DatabaseSync } from "node:sqlite";
import type {
  BinaryStream,
  OriginalBinary,
  PrivacyAdapter,
  PrivacySection
} from "./account-settings/privacy/coordinator.js";

const original = (
  render: Pick<PresentationRender, "id" | "mime" | "size_bytes" | "sha256">
): OriginalBinary => ({
  id: render.id,
  filename: `${render.id}.${render.mime === "image/png" ? "png" : "jpg"}`,
  content_type: render.mime,
  size_bytes: render.size_bytes,
  sha256: render.sha256
});

/** Presentation metadata and immutable render bytes are in SQLite. */
export class PresentationPrivacyAdapter implements PrivacyAdapter {
  readonly id = "presentations";
  constructor(private readonly sql: DatabaseSync) {}
  async quiesce(_ownerId: string, epoch: number): Promise<{ drained: true; fence_epoch: number }> {
    return { drained: true, fence_epoch: epoch };
  }
  async export(ownerId: string): Promise<PrivacySection> {
    const decks = this.sql
      .prepare(
        "SELECT id,owner_id,title,theme,slides_json,version,created_at,updated_at FROM presentations WHERE owner_id=? ORDER BY created_at"
      )
      .all(ownerId) as Record<string, unknown>[];
    const versions = this.sql
      .prepare(
        "SELECT presentation_id,owner_id,version,title,theme,slides_json,source,source_version,created_at FROM presentation_versions WHERE owner_id=? ORDER BY presentation_id,version"
      )
      .all(ownerId);
    const work_sources = this.sql
      .prepare(
        "SELECT owner_id,source_key,presentation_id,source_json,created_at FROM presentation_work_imports WHERE owner_id=? ORDER BY created_at"
      )
      .all(ownerId);
    const manifests = this.sql
      .prepare(
        "SELECT presentation_id,version,deck_version,manifest_json,created_at FROM presentation_manifests WHERE owner_id=? ORDER BY presentation_id,version"
      )
      .all(ownerId);
    const store = new PresentationRenderStore(this.sql);
    const renders = store.listOwner(ownerId);
    for (const render of renders) store.read(ownerId, render.id);
    const referenceStore = new PresentationReferenceStore(this.sql);
    const references = referenceStore.listOwner(ownerId);
    for (const reference of references) referenceStore.read(ownerId, reference.id);
    return {
      records: { decks, versions, work_sources, renders, manifests, references },
      originals: [...renders.map(original), ...references.map(original)],
      complete: true
    };
  }
  async readBinary(ownerId: string, id: string): Promise<BinaryStream | null> {
    try {
      const { render, bytes } = new PresentationRenderStore(this.sql).read(ownerId, id);
      return { original: original(render), stream: Readable.from([bytes]) };
    } catch (error) {
      if (!(error instanceof PresentationError) || error.code !== "NOT_FOUND") throw error;
    }
    try {
      const { reference, bytes } = new PresentationReferenceStore(this.sql).read(ownerId, id);
      return { original: original(reference), stream: Readable.from([bytes]) };
    } catch (error) {
      if (error instanceof PresentationError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }
  async delete(ownerId: string, epoch: number): Promise<{ deleted_records: number }> {
    const fence = this.sql
      .prepare(
        "SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND epoch=? AND state='deleting'"
      )
      .get(ownerId, epoch);
    if (!fence) throw Error("DELETION_FENCE_REQUIRED");
    const versions = this.sql
      .prepare("SELECT COUNT(*) AS n FROM presentation_versions WHERE owner_id=?")
      .get(ownerId)!;
    const renders = this.sql
      .prepare("SELECT COUNT(*) AS n FROM presentation_renders WHERE owner_id=?")
      .get(ownerId)!;
    const manifests = this.sql
      .prepare("SELECT COUNT(*) AS n FROM presentation_manifests WHERE owner_id=?")
      .get(ownerId)!;
    const references = this.sql
      .prepare("SELECT COUNT(*) AS n FROM presentation_references WHERE owner_id=?")
      .get(ownerId)!;
    const sources = this.sql
      .prepare("DELETE FROM presentation_work_imports WHERE owner_id=?")
      .run(ownerId);
    const result = this.sql.prepare("DELETE FROM presentations WHERE owner_id=?").run(ownerId);
    return {
      deleted_records:
        Number(result.changes) +
        Number(versions.n) +
        Number(sources.changes) +
        Number(renders.n) +
        Number(manifests.n) +
        Number(references.n)
    };
  }
}
