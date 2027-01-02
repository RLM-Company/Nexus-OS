import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { isAbsolute, join } from "node:path";
import {
  sniffMediaBinary,
  verifiedImageDimensions,
  estimateWavDurationSeconds,
  estimateMp3DurationSeconds,
  isCreativeMp3,
  MAX_STUDIO_VIDEO_BYTES,
  type MediaAssetExtension,
  type MediaAssetMime,
  type MediaBinary
} from "@cosmora/model-gateway";
import { canonicalUsage, type CanonicalMediaUsage, type MediaKind } from "./media-budget.js";

export type MediaJobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
export type MediaJobKind = MediaKind;
type MediaExecutionPhase = "dispatch_started" | "result_verified" | "published";

const ALLOWED_ASSET_MIMES: readonly MediaAssetMime[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "audio/mpeg",
  "audio/wav",
  "audio/ogg",
  "video/mp4"
];
const ALLOWED_ASSET_EXTENSIONS: readonly MediaAssetExtension[] = [
  "png",
  "jpg",
  "webp",
  "gif",
  "mp3",
  "wav",
  "ogg",
  "mp4"
];

export type MediaJobAsset = {
  id?: string;
  owner_id?: string;
  source_operation_id?: string;
  mime: MediaAssetMime;
  extension: MediaAssetExtension;
  bytes: number;
  sha256?: string;
  width?: number;
  height?: number;
};

export type GalleryEdit = { title: string; favorite: boolean; expected_version: number };
export type MediaJob = {
  gallery_title?: string;
  gallery_favorite?: boolean;
  gallery_version?: number;
  id: string;
  owner_id: string;
  kind: MediaJobKind;
  status: MediaJobStatus;
  created_at: string;
  updated_at: string;
  error_code: string | null;
  execution_phase?: MediaExecutionPhase;
  budget_state: "none" | "reserved" | "reconciled" | "uncertain";
  transcript: string | null;
  language?: string | null;
  duration_seconds?: number | null;
  usage?: CanonicalMediaUsage | null;
  client_request_id?: string | null;
  request_fingerprint?: string | null;
  model?: string | null;
  provider?: string | null;
  parameters?: Record<string, unknown> | null;
  asset: MediaJobAsset | null;
};

export interface CreateMediaJobMetadata {
  readonly client_request_id?: string | null;
  readonly request_fingerprint?: string | null;
  readonly model?: string | null;
  readonly provider?: string | null;
  readonly parameters?: Record<string, unknown> | null;
  readonly language?: string | null;
  readonly duration_seconds?: number | null;
}

export interface CompleteTranscriptDetails {
  readonly language?: string | null | undefined;
  readonly duration_seconds?: number | null | undefined;
  readonly usage?: CanonicalMediaUsage | null;
}

const maxAssetBytes = (kind: MediaKind) =>
  kind === "video" ? MAX_STUDIO_VIDEO_BYTES : (kind === "image" ? 16 : 8) * 1024 * 1024;

const isId = (value: string): boolean =>
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const isJob = (value: unknown): value is MediaJob => {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<MediaJob>;
  return (
    (item.gallery_title === undefined ||
      (typeof item.gallery_title === "string" && item.gallery_title.length <= 240)) &&
    (item.gallery_favorite === undefined || typeof item.gallery_favorite === "boolean") &&
    (item.gallery_version === undefined ||
      (Number.isSafeInteger(item.gallery_version) && item.gallery_version >= 0)) &&
    typeof item.id === "string" &&
    isId(item.id) &&
    typeof item.owner_id === "string" &&
    item.owner_id.length > 0 &&
    ["image", "speech", "transcription", "sfx", "music", "video"].includes(item.kind ?? "") &&
    ["queued", "running", "done", "failed", "cancelled"].includes(item.status ?? "") &&
    typeof item.created_at === "string" &&
    typeof item.updated_at === "string" &&
    (item.error_code === null || typeof item.error_code === "string") &&
    (item.execution_phase === undefined ||
      ["dispatch_started", "result_verified", "published"].includes(item.execution_phase)) &&
    (item.transcript === undefined ||
      item.transcript === null ||
      (typeof item.transcript === "string" && item.transcript.length <= 20_000)) &&
    (item.language === undefined ||
      item.language === null ||
      (typeof item.language === "string" && item.language.length <= 32)) &&
    (item.duration_seconds === undefined ||
      item.duration_seconds === null ||
      (typeof item.duration_seconds === "number" &&
        Number.isFinite(item.duration_seconds) &&
        item.duration_seconds >= 0)) &&
    (item.usage === undefined || item.usage === null || canonicalUsage(item.usage) !== null) &&
    (item.client_request_id === undefined ||
      item.client_request_id === null ||
      (typeof item.client_request_id === "string" &&
        item.client_request_id.length > 0 &&
        item.client_request_id.length <= 128)) &&
    (item.request_fingerprint === undefined ||
      item.request_fingerprint === null ||
      (typeof item.request_fingerprint === "string" && item.request_fingerprint.length <= 128)) &&
    (item.model === undefined || item.model === null || typeof item.model === "string") &&
    (item.provider === undefined || item.provider === null || typeof item.provider === "string") &&
    (item.parameters === undefined ||
      item.parameters === null ||
      (typeof item.parameters === "object" && !Array.isArray(item.parameters))) &&
    (item.budget_state === undefined ||
      ["none", "reserved", "reconciled", "uncertain"].includes(item.budget_state)) &&
    (item.asset === null ||
      (item.asset !== undefined &&
        item.asset !== null &&
        typeof item.asset === "object" &&
        (ALLOWED_ASSET_MIMES as readonly string[]).includes(item.asset.mime) &&
        (ALLOWED_ASSET_EXTENSIONS as readonly string[]).includes(item.asset.extension) &&
        Number.isSafeInteger(item.asset.bytes) &&
        (item.asset.bytes ?? 0) > 0 &&
        (item.asset.sha256 === undefined || /^[a-f0-9]{64}$/.test(item.asset.sha256))))
  );
};

const cloneJob = (job: MediaJob): MediaJob => ({
  ...job,
  ...(job.usage ? { usage: { ...job.usage } } : {}),
  ...(job.parameters ? { parameters: { ...job.parameters } } : {}),
  asset: job.asset ? { ...job.asset } : null
});

/** Single-process durable filesystem job store. Not a replacement for the canonical usage ledger. */
export class MediaFileStore {
  private readonly jobs = new Map<string, MediaJob>();
  private readonly interrupted: MediaJob[] = [];

  constructor(
    readonly directory: string,
    canRecover: (ownerId: string) => boolean = () => true
  ) {
    if (!isAbsolute(directory)) throw new Error("MEDIA_DIRECTORY_NOT_ABSOLUTE");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (lstatSync(directory).isSymbolicLink()) throw new Error("MEDIA_DIRECTORY_SYMLINK");
    for (const name of readdirSync(directory)) {
      if (!/^[a-f0-9-]{36}\.json$/i.test(name)) continue;
      try {
        const path = join(directory, name);
        if (!lstatSync(path).isFile()) continue;
        const job: unknown = JSON.parse(readFileSync(path, "utf8"));
        if (!isJob(job) || job.id !== name.slice(0, -5)) continue;
        const recovered: MediaJob = {
          ...job,
          budget_state: job.budget_state ?? "none",
          transcript: job.transcript ?? null
        };
        if (recovered.status === "queued" || recovered.status === "running") {
          const authorized = canRecover(recovered.owner_id);
          if (
            recovered.status === "running" &&
            recovered.execution_phase === "result_verified" &&
            authorized &&
            this.recoverVerifiedAsset(recovered)
          ) {
            recovered.status = "done";
            recovered.execution_phase = "published";
          } else {
            this.interrupted.push(cloneJob(recovered));
            recovered.status = authorized ? "failed" : "cancelled";
            recovered.error_code =
              recovered.execution_phase === "dispatch_started" &&
              recovered.provider !== "local-ffmpeg"
                ? "DISPATCH_OUTCOME_UNKNOWN"
                : recovered.execution_phase === "result_verified"
                  ? "corrupt_response"
                  : "INTERRUPTED";
            recovered.asset = null;
          }
          recovered.updated_at = new Date().toISOString();
          this.save(recovered);
        }
        this.jobs.set(recovered.id, recovered);
      } catch {
        /* Corrupt records are never exposed or replayed. */
      }
    }
    // Previous process is gone; remove uncommitted temporary and orphaned binaries.
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      if (!lstatSync(path).isFile()) continue;
      if (/^[a-f0-9-]{36}\.[a-f0-9-]{36}\.(tmp|asset-tmp)$/i.test(name)) {
        unlinkSync(path);
        continue;
      }
      if (/^[a-f0-9-]{36}\.(png|jpg|webp|gif|mp3|wav|ogg|mp4)\.verified$/i.test(name)) {
        unlinkSync(path);
        continue;
      }
      const match = /^([a-f0-9-]{36})\.(png|jpg|webp|gif|mp3|wav|ogg|mp4)$/i.exec(name);
      if (match) {
        const job = this.jobs.get(match[1]!);
        if (job?.status !== "done" || job.asset?.extension !== match[2]?.toLowerCase()) {
          unlinkSync(path);
        }
      }
    }
  }

  private recoverVerifiedAsset(job: MediaJob): boolean {
    const asset = job.asset;
    if (
      !asset?.sha256 ||
      asset.id !== job.id ||
      asset.owner_id !== job.owner_id ||
      asset.source_operation_id !== job.id
    )
      return false;
    const path = join(this.directory, `${job.id}.${asset.extension}`);
    if (this.readAssetFile(job, path)) return true;
    const staged = path + ".verified";
    if (!this.readAssetFile(job, staged)) return false;
    renameSync(staged, path);
    return true;
  }

  recovered(): MediaJob[] {
    return this.interrupted.map((job) => cloneJob(job));
  }

  private save(job: MediaJob): void {
    const temp = join(this.directory, `${job.id}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(job), { mode: 0o600, flag: "wx" });
      renameSync(temp, join(this.directory, `${job.id}.json`));
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
    this.jobs.set(job.id, job);
  }

  findByClientRequest(
    ownerId: string,
    kind: MediaJobKind,
    clientRequestId: string
  ): MediaJob | null {
    if (!ownerId.trim() || !clientRequestId.trim()) return null;
    for (const job of this.jobs.values()) {
      if (
        job.owner_id === ownerId &&
        job.kind === kind &&
        job.client_request_id === clientRequestId
      ) {
        return cloneJob(job);
      }
    }
    return null;
  }

  create(ownerId: string, kind: MediaJobKind, metadata: CreateMediaJobMetadata = {}): MediaJob {
    if (!ownerId.trim()) throw new Error("OWNER_REQUIRED");
    if (this.list(ownerId).length >= 200) throw new Error("MEDIA_LIMIT");
    const now = new Date().toISOString();
    const job: MediaJob = {
      id: randomUUID(),
      owner_id: ownerId,
      kind,
      status: "queued",
      created_at: now,
      updated_at: now,
      error_code: null,
      budget_state: "none",
      transcript: null,
      ...(metadata.language !== undefined ? { language: metadata.language } : {}),
      ...(metadata.duration_seconds !== undefined
        ? { duration_seconds: metadata.duration_seconds }
        : {}),
      ...(metadata.client_request_id ? { client_request_id: metadata.client_request_id } : {}),
      ...(metadata.request_fingerprint
        ? { request_fingerprint: metadata.request_fingerprint }
        : {}),
      ...(metadata.model ? { model: metadata.model } : {}),
      ...(metadata.provider ? { provider: metadata.provider } : {}),
      ...(metadata.parameters ? { parameters: { ...metadata.parameters } } : {}),
      asset: null
    };
    this.save(job);
    return cloneJob(job);
  }

  get(id: string, ownerId: string): MediaJob | null {
    if (!isId(id)) return null;
    const job = this.jobs.get(id);
    return job?.owner_id === ownerId ? cloneJob(job) : null;
  }

  list(ownerId: string): MediaJob[] {
    return [...this.jobs.values()]
      .filter((job) => job.owner_id === ownerId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .map((job) => cloneJob(job));
  }

  editGallery(id: string, owner: string, edit: GalleryEdit) {
    const job = this.get(id, owner);
    if (!job || job.kind !== "image" || job.status !== "done" || !job.asset) return null;
    if ((job.gallery_version ?? 0) !== edit.expected_version) throw Error("GALLERY_CONFLICT");
    const result = {
      gallery_title: edit.title.trim(),
      gallery_favorite: edit.favorite,
      gallery_version: edit.expected_version + 1
    };
    this.save({ ...job, ...result });
    return result;
  }

  budget(id: string, ownerId: string, state: MediaJob["budget_state"]): MediaJob | null {
    const job = this.get(id, ownerId);
    if (!job) return null;
    this.save({ ...job, budget_state: state, updated_at: new Date().toISOString() });
    return this.get(id, ownerId);
  }

  transition(
    id: string,
    ownerId: string,
    status: MediaJobStatus,
    errorCode: string | null = null,
    phase?: "dispatch_started"
  ): MediaJob | null {
    const job = this.get(id, ownerId);
    if (!job || ["done", "failed", "cancelled"].includes(job.status)) return null;
    if (status === "running" && job.status !== "queued") return null;
    if (status === "done") return null; // done requires atomic asset/transcript commit
    this.save({
      ...job,
      status,
      error_code: errorCode,
      ...(phase ? { execution_phase: phase } : {}),
      updated_at: new Date().toISOString()
    });
    return this.get(id, ownerId);
  }

  resumeInterruptedAssembly(id: string, ownerId: string): MediaJob | null {
    const job = this.get(id, ownerId);
    if (
      job?.status !== "failed" ||
      job.error_code !== "INTERRUPTED" ||
      job.kind !== "video" ||
      job.provider !== "local-ffmpeg" ||
      job.budget_state !== "none" ||
      job.parameters?.assembly !== true
    )
      return null;
    const next = {
      ...job,
      status: "queued" as const,
      error_code: null,
      updated_at: new Date().toISOString()
    };
    delete next.execution_phase;
    this.save(next);
    return cloneJob(next);
  }

  complete(
    id: string,
    ownerId: string,
    binary: MediaBinary,
    budgetState: "reconciled" | "uncertain" | "none"
  ): MediaJob | null {
    const job = this.get(id, ownerId);
    if (!job || job.status !== "running") return null;
    if (
      !ALLOWED_ASSET_MIMES.includes(binary.mime) ||
      !ALLOWED_ASSET_EXTENSIONS.includes(binary.extension) ||
      !binary.bytes.length ||
      binary.bytes.length > maxAssetBytes(job.kind)
    )
      throw new Error("CORRUPT_MEDIA_BINARY");
    if (
      job.kind === "transcription" ||
      (job.kind === "image" && !binary.mime.startsWith("image/")) ||
      (job.kind === "speech" && !binary.mime.startsWith("audio/")) ||
      (job.kind === "video" && binary.mime !== "video/mp4") ||
      ((job.kind === "sfx" || job.kind === "music") &&
        (binary.mime !== "audio/mpeg" || !isCreativeMp3(binary.bytes)))
    ) {
      throw new Error("MEDIA_TYPE_MISMATCH");
    }
    const duration =
      binary.mime === "audio/wav"
        ? estimateWavDurationSeconds(binary.bytes)
        : binary.mime === "audio/mpeg"
          ? estimateMp3DurationSeconds(binary.bytes)
          : null;
    if ((binary.mime === "audio/wav" || binary.mime === "audio/mpeg") && duration === null)
      throw new Error("CORRUPT_MEDIA_BINARY");
    const sniffed = sniffMediaBinary(binary.bytes);
    if (!sniffed || sniffed.mime !== binary.mime || sniffed.extension !== binary.extension) {
      throw new Error("CORRUPT_MEDIA_BINARY");
    }
    const imageMime =
      binary.mime === "image/png" || binary.mime === "image/jpeg" || binary.mime === "image/webp"
        ? binary.mime
        : null;
    const geometry = imageMime ? verifiedImageDimensions(binary.bytes, imageMime) : null;
    if (job.kind === "image" && !geometry) throw new Error("CORRUPT_MEDIA_BINARY");
    const path = join(this.directory, `${id}.${binary.extension}`);
    const temp = join(this.directory, `${id}.${randomUUID()}.asset-tmp`);
    const staged = path + ".verified";
    try {
      writeFileSync(temp, binary.bytes, { mode: 0o600, flag: "wx" });
      // Re-verify active ownership and running status right before committing the file.
      const current = this.jobs.get(id);
      if (!current || current.owner_id !== ownerId || current.status !== "running") {
        return null;
      }
      renameSync(temp, staged);
      const usage = canonicalUsage(binary.usage);
      const verified: MediaJob = {
        ...current,
        execution_phase: "result_verified",
        updated_at: new Date().toISOString(),
        budget_state: budgetState,
        ...(duration !== null ? { duration_seconds: duration } : {}),
        ...(usage ? { usage } : {}),
        asset: {
          id,
          owner_id: ownerId,
          source_operation_id: id,
          mime: binary.mime,
          extension: binary.extension,
          bytes: binary.bytes.length,
          ...(geometry ?? {}),
          sha256: sha256(binary.bytes)
        }
      };
      this.save(verified);
      renameSync(staged, path);
      this.save({ ...verified, status: "done", execution_phase: "published" });
      return this.get(id, ownerId);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
      if (existsSync(staged)) unlinkSync(staged);
      if (this.get(id, ownerId)?.status !== "done" && existsSync(path)) unlinkSync(path);
    }
  }

  completeTranscript(
    id: string,
    ownerId: string,
    text: string,
    budgetState: "reconciled" | "uncertain",
    details: CompleteTranscriptDetails = {}
  ): MediaJob | null {
    const job = this.get(id, ownerId);
    if (!job || job.status !== "running" || job.kind !== "transcription") return null;
    if (text.length > 20_000) throw new Error("TRANSCRIPT_TOO_LONG");
    const usage = canonicalUsage(details.usage);
    this.save({
      ...job,
      status: "done",
      execution_phase: "published",
      updated_at: new Date().toISOString(),
      transcript: text,
      ...(details.language !== undefined ? { language: details.language } : {}),
      ...(details.duration_seconds !== undefined
        ? { duration_seconds: details.duration_seconds }
        : {}),
      ...(usage ? { usage } : {}),
      budget_state: budgetState
    });
    return this.get(id, ownerId);
  }

  asset(id: string, ownerId: string): { bytes: Buffer; mime: string; extension: string } | null {
    const job = this.get(id, ownerId);
    if (job?.status !== "done" || !job.asset) return null;
    const path = join(this.directory, `${id}.${job.asset.extension}`);
    const bytes = this.readAssetFile(job, path);
    return bytes ? { bytes, mime: job.asset.mime, extension: job.asset.extension } : null;
  }

  private readAssetFile(job: MediaJob, path: string): Buffer | null {
    if (!job.asset) return null;
    try {
      const info = lstatSync(path);
      if (!info.isFile() || info.size !== job.asset.bytes || info.size > maxAssetBytes(job.kind))
        return null;
      const bytes = readFileSync(path);
      if (
        bytes.length !== job.asset.bytes ||
        (job.asset.sha256 && sha256(bytes) !== job.asset.sha256)
      ) {
        return null;
      }
      const sniffed = sniffMediaBinary(bytes);
      if (
        !sniffed ||
        sniffed.mime !== job.asset.mime ||
        sniffed.extension !== job.asset.extension
      ) {
        return null;
      }
      return bytes;
    } catch {
      return null;
    }
  }

  delete(id: string, ownerId: string): boolean {
    const job = this.get(id, ownerId);
    if (!job) return false;
    // Remove metadata first; a late callback can no longer complete this job.
    this.jobs.delete(id);
    const metadata = join(this.directory, `${id}.json`);
    if (existsSync(metadata)) unlinkSync(metadata);
    for (const extension of ALLOWED_ASSET_EXTENSIONS) {
      const path = join(this.directory, `${id}.${extension}`);
      if (existsSync(path) && lstatSync(path).isFile()) unlinkSync(path);
    }
    return true;
  }

  deleteOwner(ownerId: string): number {
    let count = 0;
    for (const job of this.list(ownerId)) if (this.delete(job.id, ownerId)) count++;
    return count;
  }
}
