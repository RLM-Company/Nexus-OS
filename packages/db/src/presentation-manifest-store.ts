import type { DatabaseSync } from "node:sqlite";
import { parseRenderReview, type RenderReview } from "./presentation-critic.js";
import { parsePresentationPlan, type PlannedSlide } from "./presentation-plan.js";
import { parsePresentationDesign, type PresentationDesign } from "./presentation-design.js";
import { PresentationError, PresentationStore } from "./presentation-store.js";
import { PresentationRenderStore } from "./presentation-render-store.js";
import { PresentationReferenceStore } from "./presentation-reference-store.js";
import {
  parseApprovedReferenceAnalysis,
  type ApprovedReferenceAnalysis
} from "./presentation-reference-analysis.js";

export type PresentationManifest = {
  source_mode: "provided" | "generate";
  source_text: string;
  reference_mode: "upload" | "search" | "automatic";
  reference_ids?: string[];
  reference_analysis?: ApprovedReferenceAnalysis;
  design: string;
  design_passport?: PresentationDesign;
  aspect_ratio: "16:9" | "4:3" | "9:16";
  quality: "draft" | "standard" | "high";
  preserve_text: boolean;
  numbering: boolean;
  plan?: PlannedSlide[];
  slides: {
    slide_id: string;
    direction: string;
    render_id: string | null;
    review?: RenderReview;
  }[];
};
export type PresentationManifestRevision = {
  presentation_id: string;
  version: number;
  deck_version: number;
  created_at: string;
  manifest: PresentationManifest;
};
type Row = Omit<PresentationManifestRevision, "manifest"> & { manifest_json: string };
const columns = "presentation_id,version,deck_version,created_at,manifest_json";
const invalid = (): never => {
  throw new PresentationError("INVALID_DECK");
};
const record = (value: unknown, keys: string[]): Record<string, unknown> => {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    return invalid();
  return value as Record<string, unknown>;
};
const text = (value: unknown, max: number): string =>
  typeof value === "string" && value.length <= max && !value.includes("\u0000") ? value : invalid();
const choice = <T extends string>(value: unknown, options: readonly T[]): T =>
  options.find((option) => option === value) ?? invalid();
const bool = (value: unknown): boolean => (typeof value === "boolean" ? value : invalid());
const id = (value: unknown): string => {
  const result = text(value, 80);
  return /^[a-zA-Z0-9_-]+$/u.test(result) ? result : invalid();
};

export function parsePresentationManifest(input: unknown): PresentationManifest {
  const value = record(input, [
    "source_mode",
    "source_text",
    "reference_mode",
    ...(input && typeof input === "object" && Object.hasOwn(input, "reference_ids")
      ? ["reference_ids"]
      : []),
    ...(input && typeof input === "object" && Object.hasOwn(input, "reference_analysis")
      ? ["reference_analysis"]
      : []),
    "design",
    ...(input && typeof input === "object" && Object.hasOwn(input, "design_passport")
      ? ["design_passport"]
      : []),
    "aspect_ratio",
    "quality",
    "preserve_text",
    "numbering",
    ...(input && typeof input === "object" && Object.hasOwn(input, "plan") ? ["plan"] : []),
    "slides"
  ]);
  if (!Array.isArray(value.slides) || value.slides.length < 1 || value.slides.length > 50)
    return invalid();
  const ids = new Set<string>();
  const slides = value.slides.map((raw: unknown) => {
    const slide = record(raw, [
      "slide_id",
      "direction",
      "render_id",
      ...(raw && typeof raw === "object" && Object.hasOwn(raw, "review") ? ["review"] : [])
    ]);
    const slideId = id(slide.slide_id);
    if (ids.has(slideId)) return invalid();
    ids.add(slideId);
    let review: RenderReview | undefined;
    if (slide.review !== undefined) {
      if (slide.render_id === null) return invalid();
      try {
        review = parseRenderReview(slide.review);
      } catch {
        return invalid();
      }
    }
    return {
      ...(review ? { review } : {}),
      slide_id: slideId,
      direction: text(slide.direction, 2000),
      render_id: slide.render_id === null ? null : id(slide.render_id)
    };
  });
  const referenceIds = value.reference_ids;
  if (referenceIds !== undefined && (!Array.isArray(referenceIds) || referenceIds.length > 12))
    return invalid();
  const selected = (referenceIds as unknown[] | undefined)?.map(id);
  if (selected && new Set(selected).size !== selected.length) return invalid();
  let approved: ApprovedReferenceAnalysis | undefined;
  if (value.reference_analysis !== undefined) {
    try {
      approved = parseApprovedReferenceAnalysis(value.reference_analysis);
    } catch {
      return invalid();
    }
    if (!selected?.length || selected.length > 2 || value.reference_mode === "automatic")
      return invalid();
  }
  let passport: PresentationDesign | undefined;
  if (value.design_passport !== undefined) {
    try {
      passport = parsePresentationDesign(value.design_passport);
    } catch {
      return invalid();
    }
  }
  const result: PresentationManifest = {
    source_mode: choice(value.source_mode, ["provided", "generate"]),
    source_text: text(value.source_text, 40_000),
    reference_mode: choice(value.reference_mode, ["upload", "search", "automatic"]),
    ...(selected ? { reference_ids: selected } : {}),
    ...(approved ? { reference_analysis: approved } : {}),
    design: text(value.design, 8000),
    ...(passport ? { design_passport: passport } : {}),
    aspect_ratio: choice(value.aspect_ratio, ["16:9", "4:3", "9:16"]),
    quality: choice(value.quality, ["draft", "standard", "high"]),
    preserve_text: bool(value.preserve_text),
    numbering: bool(value.numbering),
    slides
  };
  if (value.plan !== undefined) {
    if (!result.design_passport) return invalid();
    try {
      result.plan = parsePresentationPlan(
        value.plan,
        result.slides.map((slide) => slide.slide_id),
        result.source_mode === "provided" && result.preserve_text ? result.source_text : undefined
      );
    } catch {
      return invalid();
    }
  }
  if (
    (result.source_mode === "provided" && !result.source_text.trim()) ||
    Buffer.byteLength(JSON.stringify(result), "utf8") > 200_000
  )
    return invalid();
  return result;
}

const view = ({ manifest_json, ...row }: Row): PresentationManifestRevision => ({
  ...row,
  manifest: parsePresentationManifest(JSON.parse(manifest_json))
});

/** Draft configuration and explicit render selections, not authority to execute a model. */
export class PresentationManifestStore {
  constructor(
    private readonly sql: DatabaseSync,
    private readonly now: () => string = () => new Date().toISOString()
  ) {}

  get(owner: string, presentationId: string): PresentationManifestRevision | null {
    new PresentationStore(this.sql).get(owner, presentationId);
    const row = this.sql
      .prepare(
        `SELECT ${columns} FROM presentation_manifests WHERE owner_id=? AND presentation_id=? ORDER BY version DESC LIMIT 1`
      )
      .get(owner, presentationId) as Row | undefined;
    return row ? view(row) : null;
  }

  revision(owner: string, presentationId: string, version: number): PresentationManifestRevision {
    const row = this.sql
      .prepare(
        `SELECT ${columns} FROM presentation_manifests WHERE owner_id=? AND presentation_id=? AND version=?`
      )
      .get(owner, presentationId, version) as Row | undefined;
    if (!row) throw new PresentationError("NOT_FOUND");
    return view(row);
  }

  save(
    owner: string,
    presentationId: string,
    expectedVersion: number,
    expectedDeckVersion: number,
    input: unknown
  ): PresentationManifestRevision {
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return invalid();
    const manifest = parsePresentationManifest(input);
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
      const current = this.get(owner, presentationId);
      if (deck.version !== expectedDeckVersion || (current?.version ?? 0) !== expectedVersion)
        throw new PresentationError("CONFLICT");
      if (
        deck.slides.length !== manifest.slides.length ||
        deck.slides.some((slide, index) => slide.id !== manifest.slides[index]?.slide_id)
      )
        return invalid();
      const references = new PresentationReferenceStore(this.sql);
      for (const referenceId of manifest.reference_ids ?? []) {
        const { reference } = references.read(owner, referenceId);
        if (reference.presentation_id !== presentationId) return invalid();
      }
      const renders = new PresentationRenderStore(this.sql);
      for (const slide of manifest.slides) {
        if (slide.render_id === null) continue;
        const { render } = renders.read(owner, slide.render_id);
        if (
          render.presentation_id !== presentationId ||
          render.slide_id !== slide.slide_id ||
          render.source_version !== deck.version
        )
          return invalid();
      }
      const version = expectedVersion + 1;
      this.sql
        .prepare(
          "INSERT INTO presentation_manifests(presentation_id,owner_id,version,deck_version,manifest_json,created_at) VALUES(?,?,?,?,?,?)"
        )
        .run(presentationId, owner, version, deck.version, JSON.stringify(manifest), this.now());
      this.sql
        .prepare(
          "DELETE FROM presentation_manifests WHERE presentation_id=? AND owner_id=? AND version<=?"
        )
        .run(presentationId, owner, version - 20);
      const result = this.revision(owner, presentationId, version);
      this.sql.exec("COMMIT");
      return result;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    }
  }
}
