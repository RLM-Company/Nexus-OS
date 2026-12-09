import {
  openDatabase,
  PresentationManifestStore,
  PresentationRenderStore,
  PresentationStore,
  runMigrations,
  type PresentationManifest
} from "@cosmora/db";
import { expect, it } from "vitest";
import { PresentationPrivacyAdapter } from "../src/presentation-privacy.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0GQAAAAASUVORK5CYII=",
  "base64"
);
const draft = (slideId: string): PresentationManifest => ({
  source_mode: "provided",
  source_text: "Original text",
  reference_mode: "search",
  design: "Minimalist",
  aspect_ratio: "16:9",
  quality: "high",
  preserve_text: true,
  numbering: false,
  slides: [{ slide_id: slideId, direction: "Cover", render_id: null }]
});

it("persists draft revisions and binds explicit render selections to owner, slide and deck", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const decks = new PresentationStore(db.sqlite);
    const store = new PresentationManifestStore(db.sqlite);
    const renders = new PresentationRenderStore(db.sqlite);
    const deck = decks.create("alice", "First");
    const slide = deck.slides[0]!.id;
    const input = draft(slide);
    expect(store.get("alice", deck.id)).toBeNull();
    expect(store.save("alice", deck.id, 0, 1, input).version).toBe(1);
    expect(() => store.save("alice", deck.id, 0, 1, input)).toThrow("CONFLICT");
    expect(() => store.get("bob", deck.id)).toThrow("NOT_FOUND");
    const other = decks.create("alice", "Other");
    const foreign = renders.put("alice", other.id, other.slides[0]!.id, 1, "image/png", png);
    const selected = (renderId: string) => ({
      ...input,
      slides: [{ ...input.slides[0]!, render_id: renderId }]
    });
    expect(() => store.save("alice", deck.id, 1, 1, selected(foreign.id))).toThrow("INVALID_DECK");
    const own = renders.put("alice", deck.id, slide, 1, "image/png", png);
    expect(store.save("alice", deck.id, 1, 1, selected(own.id)).version).toBe(2);
    expect(store.revision("alice", deck.id, 1).manifest).toEqual(input);
    const updated = decks.save("alice", deck.id, 1, { ...deck, title: "Changed" });
    expect(() => store.save("alice", deck.id, 2, 1, input)).toThrow("CONFLICT");
    expect(() => store.save("alice", deck.id, 2, 2, selected(own.id))).toThrow("INVALID_DECK");
    expect(store.save("alice", deck.id, 2, 2, input).deck_version).toBe(updated.version);
    expect(() => store.save("alice", deck.id, 3, 2, { ...input, source_text: "" })).toThrow(
      "INVALID_DECK"
    );
    const privacy = new PresentationPrivacyAdapter(db.sqlite);
    expect((await privacy.export("alice")).records.manifests).toHaveLength(3);
    expect((await privacy.export("bob")).records.manifests).toEqual([]);
    decks.delete("alice", deck.id, updated.version);
    expect((await privacy.export("alice")).records.manifests).toEqual([]);
  } finally {
    db.close();
  }
});

it("keeps bounded immutable history and refuses writes while the owner is fenced", async () => {
  const db = openDatabase(":memory:");
  try {
    await runMigrations(db);
    const deck = new PresentationStore(db.sqlite).create("alice", "History");
    const store = new PresentationManifestStore(db.sqlite);
    const input = draft(deck.slides[0]!.id);
    for (let i = 0; i < 21; i++) store.save("alice", deck.id, i, 1, input);
    expect(() => store.revision("alice", deck.id, 1)).toThrow("NOT_FOUND");
    expect(store.revision("alice", deck.id, 2).version).toBe(2);
    expect(() =>
      db.sqlite.prepare("UPDATE presentation_manifests SET deck_version=2").run()
    ).toThrow("PRESENTATION_MANIFEST_IMMUTABLE");
    db.sqlite
      .prepare(
        "INSERT INTO kosmora_owner_data_lifecycle(owner_id,epoch,state,operation_id,started_at,updated_at) VALUES('alice',1,'quiescing','op','now','now')"
      )
      .run();
    expect(() => store.save("alice", deck.id, 21, 1, input)).toThrow("OWNER_DATA_FENCED");
    db.sqlite
      .prepare("UPDATE kosmora_owner_data_lifecycle SET state='deleting' WHERE owner_id='alice'")
      .run();
    const privacy = new PresentationPrivacyAdapter(db.sqlite);
    expect((await privacy.delete("alice", 1)).deleted_records).toBe(22);
    expect((await privacy.export("alice")).records.manifests).toEqual([]);
  } finally {
    db.close();
  }
});
