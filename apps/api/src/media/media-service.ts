import { createHash } from "node:crypto";
import {
  MediaCapabilityError,
  AUDIO_CREATIVE_ROUTES,
  VIDEO_CREATIVE_ROUTE,
  MAX_STUDIO_VIDEO_BYTES,
  type GeminiVideoMediaAdapter,
  type VideoAspectRatio,
  type CreativeAudioKind,
  type ElevenLabsMediaAdapter,
  MediaCapabilityRegistry,
  MediaProviderError,
  OpenAIMediaAdapter,
  estimateWavDurationSeconds,
  validateImageParameters,
  validateSpeechParameters,
  validateTranscriptionParameters,
  verifyAudioRecordingSignature,
  imageMaskMatches,
  type ImageAdapterOptions,
  type ImageEditAdapterOptions,
  type ImageGenerationParametersInput,
  type MediaAudioMime,
  type MediaCapability,
  type SpeechAdapterOptions,
  type SpeechGenerationParametersInput,
  type TranscribeAdapterOptions,
  type TranscribeAdapterResult
} from "@cosmora/model-gateway";
import {
  canonicalUsage,
  type CanonicalMediaUsage,
  type MediaKind,
  type OwnerMediaBudget
} from "./media-budget.js";
import {
  MediaFileStore,
  type GalleryEdit,
  type CreateMediaJobMetadata,
  type MediaJob
} from "./media-store.js";
import {
  CHAT_ATTACHMENT_LIMITS,
  isValidChatAttachments,
  type ChatImageAttachment,
  type StudioStoryboard,
  type StudioStoryboardChange
} from "@cosmora/contracts";
import {
  deleteStoryboard,
  emptyStoryboard,
  readStoryboard,
  updateStoryboard
} from "./media-storyboard.js";

import {
  VIDEO_ASSEMBLY_MAX_CLIPS,
  VIDEO_ASSEMBLY_TIMEOUT_MS,
  type VideoAssembler
} from "./video-assembly.js";

type AudioMime = MediaAudioMime;
type GeneratedBinary = Awaited<ReturnType<OpenAIMediaAdapter["generateImage"]>> & {
  usage?: CanonicalMediaUsage;
};
export type MediaAdapter = {
  readonly supportsImageMask?: boolean;
  editImage?(
    prompt: string,
    references: readonly ChatImageAttachment[],
    model: "gpt-image-1",
    signal: AbortSignal,
    options?: ImageEditAdapterOptions
  ): Promise<GeneratedBinary>;
  generateImage(
    prompt: string,
    model: "gpt-image-1",
    signal: AbortSignal,
    options?: ImageAdapterOptions
  ): Promise<GeneratedBinary>;
  speak(
    text: string,
    model: "gpt-4o-mini-tts",
    signal: AbortSignal,
    options?: SpeechAdapterOptions
  ): Promise<GeneratedBinary>;
  transcribe(
    bytes: Uint8Array,
    mime: AudioMime,
    model: "gpt-4o-mini-transcribe",
    signal: AbortSignal,
    options?: TranscribeAdapterOptions
  ): Promise<string>;
  /** Optional: canonical provider usage and metadata for transcription when provider returns it. */
  transcribeWithUsage?(
    bytes: Uint8Array,
    mime: AudioMime,
    model: "gpt-4o-mini-transcribe",
    signal: AbortSignal,
    options?: TranscribeAdapterOptions
  ): Promise<TranscribeAdapterResult>;
};
export interface MediaOptions {
  imageStudioConcurrency?: number;
  imageEditingEnabled?: boolean;
  baseUrl?: string;
  directory?: string;
  apiKey?: string;
  paidEnabled?: boolean;
  adapter?: MediaAdapter;
  creativeAudio?: Pick<ElevenLabsMediaAdapter, "generate">;
  video?: Pick<GeminiVideoMediaAdapter, "generate">;
  videoAssembler?: VideoAssembler;
  ownerBudget?: OwnerMediaBudget;
  registry?: MediaCapabilityRegistry;
  emergencyStopped?: () => boolean;
  ownerActive?: (ownerId: string) => boolean;
  executionTimeoutMs?: number;
}

export interface EnqueueImageRequest extends ImageGenerationParametersInput {
  readonly studio_parallel?: boolean | undefined;
  readonly studio_profile?: { id: string; version: number } | undefined;
  readonly source_job_id?: string | undefined;
  readonly mask_base64?: string | undefined;
  readonly source_sha256?: string | undefined;
  readonly client_request_id?: string | undefined;
}

export interface EnqueueSpeechRequest extends SpeechGenerationParametersInput {
  readonly client_request_id?: string | undefined;
}

export interface EnqueueTranscriptionRequest {
  readonly client_request_id?: string | undefined;
  readonly language?: string | undefined;
  readonly duration_seconds?: number | undefined;
}

const MAX_RECORDING_BYTES = 1_500_000;
const MAX_RECORDING_DURATION_SECONDS = 60;
const DEFAULT_MAX_MS = 60_000;
const QUIESCE_DRAIN_MS = 1_000;
const FENCE_POLL_MS = 100;

const sha256Hex = (input: string | Uint8Array): string =>
  createHash("sha256").update(input).digest("hex");

const normalizeClientRequestId = (value: string | undefined): string | null => {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(value)
  ) {
    throw new Error("INVALID_CLIENT_REQUEST_ID");
  }
  return value;
};

import { canAdmitMedia, studioImageSlots } from "./image-studio-admission.js";

export class MediaService {
  private readonly store: MediaFileStore | null;
  private readonly adapter: MediaAdapter | undefined;
  private readonly creativeAudio: MediaOptions["creativeAudio"];
  private readonly video: MediaOptions["video"];
  private readonly videoAssembler: VideoAssembler | undefined;
  private readonly registry: MediaCapabilityRegistry;
  private readonly budget: OwnerMediaBudget | undefined;
  private readonly running = new Map<
    string,
    { owner: string; studioImage: boolean; controller: AbortController; task: Promise<void> }
  >();
  private readonly closedOwners = new Set<string>();
  private closed = false;
  private readonly paidEnabled: boolean;
  private readonly imageEditingEnabled: boolean;
  private readonly providerId: string;
  private readonly emergencyStopped: () => boolean;
  private readonly ownerActive: (ownerId: string) => boolean;
  private readonly executionTimeoutMs: number;
  private readonly imageStudioConcurrency: number;

  constructor(options: MediaOptions = {}) {
    this.creativeAudio = options.creativeAudio;
    this.video = options.video;
    this.videoAssembler = options.videoAssembler;
    this.paidEnabled = options.paidEnabled === true;
    this.imageStudioConcurrency = studioImageSlots(options.imageStudioConcurrency);
    this.imageEditingEnabled = options.imageEditingEnabled === true;
    this.providerId = options.baseUrl?.startsWith("https://ru.cheapvibecode.ru/")
      ? "cheapvibecode"
      : "openai";
    this.registry =
      options.registry ??
      new MediaCapabilityRegistry(
        options.baseUrl?.startsWith("https://ru.cheapvibecode.ru/")
          ? ["image_generation"]
          : undefined
      );
    this.adapter =
      options.adapter ??
      (options.apiKey ? new OpenAIMediaAdapter(options.apiKey, fetch, options.baseUrl) : undefined);
    this.emergencyStopped = options.emergencyStopped ?? (() => false);
    this.ownerActive = options.ownerActive ?? (() => true);
    this.store = options.directory
      ? new MediaFileStore(options.directory, (ownerId) => {
          try {
            return !this.emergencyStopped() && this.ownerActive(ownerId);
          } catch {
            return false;
          }
        })
      : null;
    this.budget = options.ownerBudget;
    this.executionTimeoutMs = options.executionTimeoutMs ?? DEFAULT_MAX_MS;
    if (
      !Number.isSafeInteger(this.executionTimeoutMs) ||
      this.executionTimeoutMs < 1 ||
      this.executionTimeoutMs > 120_000
    )
      throw new Error("INVALID_MEDIA_DEADLINE");
    // Crash recovery never dispatches again. A pre-existing reservation remains
    // held until canonical ownerBudget explicitly reconciles it.
    if (this.store && this.budget) {
      for (const job of this.store.recovered())
        if (job.budget_state === "reserved" || job.budget_state === "uncertain") {
          void Promise.resolve()
            .then(() =>
              this.budget!.uncertain({
                ownerId: job.owner_id,
                operationId: job.id,
                reason: "INTERRUPTED"
              })
            )
            .then(() => {
              this.store?.budget(job.id, job.owner_id, "uncertain");
            })
            .catch(() => {
              /* A reserved hold MUST NOT be cleared on ledger error. */
            });
        }
    }
  }

  capabilities(): Record<
    MediaCapability,
    {
      ready: boolean;
      model: string | null;
      provider: string | null;
      reason: string | null;
      constraints?: unknown;
    }
  > & { image_editing: { ready: boolean; model: string | null; reason: string | null } } {
    const result = {} as ReturnType<MediaService["capabilities"]>;
    for (const capability of ["image_generation", "transcription", "speech"] as const) {
      const route = this.registry.route(capability);
      const reason = !route
        ? "REGISTRY_UNAVAILABLE"
        : !this.store
          ? "STORAGE_UNAVAILABLE"
          : !this.adapter
            ? "CREDENTIAL_UNAVAILABLE"
            : !this.paidEnabled
              ? "PAID_EXECUTION_DISABLED"
              : !this.budget
                ? "BUDGET_UNAVAILABLE"
                : this.emergencyStopped()
                  ? "EMERGENCY_STOP"
                  : this.closed
                    ? "MEDIA_STOPPED"
                    : null;
      result[capability] = {
        ready: reason === null,
        model: route?.model ?? null,
        provider: route ? this.providerId : null,
        reason,
        constraints:
          route?.imageConstraints ??
          route?.transcriptionConstraints ??
          route?.speechConstraints ??
          null
      };
    }
    const reason =
      result.image_generation.reason ??
      (!this.imageEditingEnabled || !this.adapter?.editImage ? "EDITING_UNAVAILABLE" : null);
    result.image_editing = { ready: reason === null, model: result.image_generation.model, reason };
    return result;
  }

  imageMaskCapability() {
    const editing = this.capabilities().image_editing;
    const reason = editing.reason ?? (this.adapter?.supportsImageMask ? null : "MASK_UNAVAILABLE");
    return { ...editing, ready: reason === null, reason };
  }

  creativeCapability(kind: CreativeAudioKind | "video") {
    const route = kind === "video" ? VIDEO_CREATIVE_ROUTE : AUDIO_CREATIVE_ROUTES[kind];
    const adapter = kind === "video" ? this.video : this.creativeAudio;
    const reason = !adapter
      ? "REGISTRY_UNAVAILABLE"
      : !this.store
        ? "STORAGE_UNAVAILABLE"
        : !this.paidEnabled
          ? "PAID_EXECUTION_DISABLED"
          : !this.budget
            ? "BUDGET_UNAVAILABLE"
            : this.closed
              ? "MEDIA_STOPPED"
              : this.emergencyStopped()
                ? "EMERGENCY_STOP"
                : null;
    return {
      ready: reason === null,
      reason,
      model: adapter ? route.model : null,
      provider: adapter ? route.provider : null,
      constraints: { minSeconds: route.minSeconds, maxSeconds: route.maxSeconds }
    };
  }

  enqueueCreativeAudio(
    ownerId: string,
    kind: CreativeAudioKind,
    value: string,
    seconds: number,
    instrumental: boolean,
    consent: boolean,
    clientRequest?: string
  ): MediaJob {
    const prompt = value.trim();
    const route = AUDIO_CREATIVE_ROUTES[kind];
    if (!prompt) throw Error("TEXT_REQUIRED");
    if (
      prompt.length > 1800 ||
      !Number.isInteger(seconds) ||
      seconds < route.minSeconds ||
      seconds > route.maxSeconds ||
      (kind === "sfx" && instrumental)
    )
      throw Error("CREATIVE_OPTIONS_INVALID");
    return this.submit(
      ownerId,
      kind,
      consent,
      {
        client_request_id: normalizeClientRequestId(clientRequest),
        request_fingerprint: sha256Hex(JSON.stringify([kind, prompt, seconds, instrumental])),
        parameters: {
          duration_seconds: seconds,
          ...(kind === "music" ? { instrumental } : {}),
          prompt_sha256: sha256Hex(prompt)
        }
      },
      async (signal) => ({
        binary: await this.creativeAudio!.generate(kind, prompt, seconds, instrumental, signal)
      }),
      kind === "music" ? 180_000 : 60_000
    );
  }

  enqueueVideo(
    ownerId: string,
    request: {
      prompt: string;
      duration_seconds: number;
      aspect_ratio: VideoAspectRatio;
      explicit_paid_consent: boolean;
      scene?: { id: string; version: number };
    },
    clientRequest?: string
  ): MediaJob {
    const prompt = request.prompt.trim();
    const seconds = request.duration_seconds;
    if (!prompt) throw Error("TEXT_REQUIRED");
    if (
      prompt.length > 1800 ||
      !Number.isInteger(seconds) ||
      seconds < VIDEO_CREATIVE_ROUTE.minSeconds ||
      seconds > VIDEO_CREATIVE_ROUTE.maxSeconds ||
      !["16:9", "9:16"].includes(request.aspect_ratio)
    )
      throw Error("CREATIVE_OPTIONS_INVALID");

    const aspectRatio = request.aspect_ratio;
    const sceneId = request.scene?.id;
    const sceneVersion = request.scene?.version;
    return this.submit(
      ownerId,
      "video",
      request.explicit_paid_consent,
      {
        client_request_id: normalizeClientRequestId(clientRequest),
        request_fingerprint: sha256Hex(
          JSON.stringify([prompt, seconds, aspectRatio, sceneId, sceneVersion])
        ),
        parameters: {
          duration_seconds: seconds,
          aspect_ratio: aspectRatio,
          resolution: VIDEO_CREATIVE_ROUTE.resolution,
          ...(sceneId ? { scene_id: sceneId, scene_version: sceneVersion } : {}),
          prompt_sha256: sha256Hex(prompt)
        }
      },
      async (signal) => ({
        binary: await this.video!.generate(prompt, seconds, aspectRatio, signal)
      }),
      240_000,
      sceneId
        ? () => {
            const revision = this.storyboard(ownerId)
              .scenes.find(({ id }) => id === sceneId)
              ?.revisions.find(({ version }) => version === sceneVersion);
            if (!revision) throw Error("STORYBOARD_SCENE_NOT_FOUND");
            if (revision.description !== prompt || revision.duration_seconds !== seconds)
              throw Error("STORYBOARD_CONFLICT");
          }
        : undefined
    );
  }

  videoAssemblyCapability() {
    const reason = !this.store
      ? "STORAGE_UNAVAILABLE"
      : !this.videoAssembler
        ? "VIDEO_ASSEMBLER_UNAVAILABLE"
        : this.closed
          ? "MEDIA_STOPPED"
          : this.emergencyStopped()
            ? "EMERGENCY_STOP"
            : null;
    return { ready: reason === null, reason, model: null, max_clips: VIDEO_ASSEMBLY_MAX_CLIPS };
  }

  enqueueVideoAssembly(
    ownerId: string,
    request: { storyboard_version: number; clip_job_ids: string[] },
    clientRequest: string | undefined
  ): MediaJob {
    const requestId = normalizeClientRequestId(clientRequest);
    if (!requestId) throw Error("INVALID_CLIENT_REQUEST_ID");
    const { storyboard_version } = request;
    const clip_job_ids = [...request.clip_job_ids];
    if (
      clip_job_ids.length < 2 ||
      clip_job_ids.length > VIDEO_ASSEMBLY_MAX_CLIPS ||
      new Set(clip_job_ids).size !== clip_job_ids.length
    )
      throw Error("VIDEO_ASSEMBLY_LIMIT");
    const sourceHashes: string[] = [];
    return this.submit(
      ownerId,
      "video",
      true,
      {
        client_request_id: requestId,
        request_fingerprint: sha256Hex(
          JSON.stringify(["assembly", storyboard_version, clip_job_ids])
        ),
        parameters: { assembly: true, storyboard_version, clip_job_ids, clip_sha256: sourceHashes }
      },
      async (signal) => ({
        binary: await this.videoAssembler!(
          clip_job_ids.map((id, index) => () => {
            const asset = this.asset(id, ownerId);
            return asset && sourceHashes[index] === sha256Hex(asset.bytes) ? asset.bytes : null;
          }),
          signal
        )
      }),
      VIDEO_ASSEMBLY_TIMEOUT_MS,
      () => {
        const board = this.storyboard(ownerId);
        if (board.version !== storyboard_version || board.scenes.length !== clip_job_ids.length)
          throw Error("STORYBOARD_CONFLICT");
        let bytes = 0;
        clip_job_ids.forEach((id, index) => {
          const clip = this.get(id, ownerId);
          if (
            !clip ||
            clip.status !== "done" ||
            clip.kind !== "video" ||
            clip.asset?.mime !== "video/mp4" ||
            !clip.asset.sha256
          )
            throw Error("MEDIA_SOURCE_NOT_FOUND");
          const scene = board.scenes[index]!;
          if (
            clip.parameters?.scene_id !== scene.id ||
            !scene.accepted_version ||
            clip.parameters.scene_version !== scene.accepted_version ||
            (scene.selected_clip_id !== undefined && scene.selected_clip_id !== id)
          )
            throw Error("STORYBOARD_CONFLICT");
          bytes += clip.asset.bytes;
          sourceHashes.push(clip.asset.sha256);
        });
        if (bytes > MAX_STUDIO_VIDEO_BYTES) throw Error("VIDEO_ASSEMBLY_LIMIT");
      },
      true
    );
  }

  private check(capability: MediaCapability, consent: boolean, ownerId: string): void {
    if (
      !this.capabilities()[capability].ready ||
      this.closedOwners.has(ownerId) ||
      !this.ownerActive(ownerId)
    )
      throw new Error("MEDIA_UNAVAILABLE");
    if (!consent) throw new Error("CONSENT_REQUIRED");
  }

  editGallery(id: string, owner: string, edit: GalleryEdit) {
    if (this.closed || !this.store || this.closedOwners.has(owner) || !this.ownerActive(owner))
      throw Error("MEDIA_UNAVAILABLE");
    return this.store.editGallery(id, owner, edit);
  }

  storageReady(): boolean {
    return this.store !== null;
  }

  imageStudioCapability() {
    const capabilities = this.capabilities();
    const image = capabilities.image_generation;
    return {
      ready: image.ready,
      provider: image.provider,
      model: image.model,
      reason: image.reason,
      constraints: image.constraints ?? null,
      owner_slots: this.imageStudioConcurrency,
      global_slots: 4,
      max_variants: 8,
      reference_limit: 2,
      editing_ready: capabilities.image_editing.ready,
      editing_reason: capabilities.image_editing.reason,
      live_probe_performed: false,
      native_count: 1,
      queue_mode: "client_explicit" as const
    };
  }

  list(ownerId: string): MediaJob[] {
    return this.store?.list(ownerId) ?? [];
  }

  get(id: string, ownerId: string): MediaJob | null {
    return this.store?.get(id, ownerId) ?? null;
  }

  asset(id: string, ownerId: string) {
    return this.store?.asset(id, ownerId) ?? null;
  }

  private submit(
    ownerId: string,
    kind: MediaKind,
    consent: boolean,
    metadata: CreateMediaJobMetadata,
    work: (signal: AbortSignal) => Promise<{
      binary?: GeneratedBinary;
      text?: string;
      language?: string | null;
      duration_seconds?: number | null;
      usage?: CanonicalMediaUsage;
    }>,
    timeoutMs = this.executionTimeoutMs,
    prepare?: () => void,
    localAssembly = false,
    studioImage = false
  ): MediaJob {
    const capability =
      kind === "image" ? "image_generation" : kind === "speech" ? "speech" : "transcription";
    const creative =
      kind === "video"
        ? VIDEO_CREATIVE_ROUTE
        : kind === "sfx" || kind === "music"
          ? AUDIO_CREATIVE_ROUTES[kind]
          : null;
    if (this.closed || !this.store || this.closedOwners.has(ownerId) || !this.ownerActive(ownerId))
      throw Error("MEDIA_UNAVAILABLE");
    if (!consent) throw Error("CONSENT_REQUIRED");

    let interruptedAssembly: MediaJob | undefined;
    // Idempotent client_request_id check BEFORE busy/quota checks so retries return the existing job.
    if (metadata.client_request_id) {
      const existing = this.store.findByClientRequest(ownerId, kind, metadata.client_request_id);
      if (existing) {
        if (
          existing.request_fingerprint &&
          metadata.request_fingerprint &&
          existing.request_fingerprint !== metadata.request_fingerprint
        ) {
          throw new Error("IDEMPOTENCY_CONFLICT");
        }
        if (
          localAssembly &&
          existing.provider === "local-ffmpeg" &&
          existing.status === "failed" &&
          existing.error_code === "INTERRUPTED"
        )
          interruptedAssembly = existing;
        else return existing;
      }
    }

    if (localAssembly) {
      if (!this.videoAssemblyCapability().ready) throw Error("MEDIA_UNAVAILABLE");
    } else if (kind === "sfx" || kind === "music" || kind === "video") {
      if (!this.creativeCapability(kind).ready) throw Error("MEDIA_UNAVAILABLE");
    } else this.check(capability, consent, ownerId);

    if (
      !canAdmitMedia(
        ownerId,
        [...this.running.values()],
        this.list(ownerId).filter((job) => job.status === "queued" || job.status === "running")
          .length,
        studioImage,
        this.imageStudioConcurrency
      )
    ) {
      throw new Error("MEDIA_BUSY");
    }

    const route = creative ?? this.registry.route(capability);
    if (!route) throw new Error("MEDIA_UNAVAILABLE");

    prepare?.();
    if (
      interruptedAssembly &&
      JSON.stringify(interruptedAssembly.parameters?.clip_sha256) !==
        JSON.stringify(metadata.parameters?.clip_sha256)
    )
      throw Error("STORYBOARD_CONFLICT");
    const job = interruptedAssembly
      ? this.store.resumeInterruptedAssembly(interruptedAssembly.id, ownerId)
      : this.store.create(ownerId, kind, {
          ...metadata,
          ...(localAssembly
            ? { provider: "local-ffmpeg" }
            : { model: route.model, provider: creative?.provider ?? this.providerId })
        });
    if (!job) throw Error("STORYBOARD_CONFLICT");
    const controller = new AbortController();
    const task = new Promise<void>((resolve) => {
      queueMicrotask(() => {
        void this.execute(job, controller, work, timeoutMs).finally(resolve);
      });
    });
    this.running.set(job.id, { owner: ownerId, studioImage, controller, task });
    return job;
  }

  enqueue(
    ownerId: string,
    kind: "image" | "speech",
    value: string,
    consent: boolean,
    optionsOrReferences:
      EnqueueImageRequest | EnqueueSpeechRequest | readonly ChatImageAttachment[] = {},
    references: readonly ChatImageAttachment[] = []
  ): MediaJob {
    const requestOptions = (Array.isArray(optionsOrReferences) ? {} : optionsOrReferences) as
      EnqueueImageRequest | EnqueueSpeechRequest;
    const resolvedReferences: readonly ChatImageAttachment[] = Array.isArray(optionsOrReferences)
      ? (optionsOrReferences as ChatImageAttachment[])
      : references;
    const inputs = resolvedReferences.map((reference) => ({ ...reference }));
    const source =
      kind === "image" ? (requestOptions as EnqueueImageRequest).source_job_id : undefined;
    const editing = Boolean(source || inputs.length);
    if (editing && (kind !== "image" || !this.capabilities().image_editing.ready))
      throw new Error("IMAGE_EDITING_UNAVAILABLE");
    if ((source && inputs.length >= 2) || (inputs.length && !isValidChatAttachments(inputs)))
      throw new Error("IMAGE_REFERENCES_INVALID");
    const capability = kind === "image" ? "image_generation" : "speech";
    const route = this.registry.route(capability);
    if (!route || !this.adapter) throw new Error("MEDIA_UNAVAILABLE");

    const clientRequestId = normalizeClientRequestId(requestOptions.client_request_id);
    const trimmed = value.trim();
    if (!trimmed) throw new Error("TEXT_REQUIRED");

    if (kind === "image") {
      if (trimmed.length > 2000) throw new MediaCapabilityError("PROMPT_TOO_LONG");
      const studioImage = (requestOptions as EnqueueImageRequest).studio_parallel === true;
      const studioProfile = (requestOptions as EnqueueImageRequest).studio_profile;
      const { mask_base64: encodedMask, source_sha256: expectedSourceHash } =
        requestOptions as EnqueueImageRequest;
      if (
        expectedSourceHash !== undefined &&
        (!encodedMask || !/^[a-f0-9]{64}$/u.test(expectedSourceHash))
      )
        throw new Error("IMAGE_MASK_INVALID");
      let mask: Buffer | undefined;
      if (encodedMask !== undefined) {
        if (!this.imageMaskCapability().ready) throw new Error("IMAGE_MASK_UNAVAILABLE");
        if (
          (!source && inputs[0]?.media_type !== "image/png") ||
          encodedMask.length > 2_000_000 ||
          !/^[A-Za-z0-9+/]+={0,2}$/u.test(encodedMask)
        )
          throw new Error("IMAGE_MASK_INVALID");
        mask = Buffer.from(encodedMask, "base64");
        if (
          mask.toString("base64") !== encodedMask ||
          (!source && !imageMaskMatches(mask, Buffer.from(inputs[0]!.data_base64, "base64")))
        )
          throw new Error("IMAGE_MASK_INVALID");
      }
      const maskDigest = mask && sha256Hex(mask);
      const referenceSourceHash =
        mask && !source ? sha256Hex(Buffer.from(inputs[0]!.data_base64, "base64")) : undefined;
      if (referenceSourceHash && expectedSourceHash && expectedSourceHash !== referenceSourceHash)
        throw new Error("IMAGE_SOURCE_CHANGED");
      const validated = validateImageParameters(route, requestOptions);
      const fingerprint = sha256Hex(
        JSON.stringify({
          kind: "image",
          prompt: trimmed,
          size: validated.size,
          aspect_ratio: validated.aspect_ratio,
          quality: validated.quality,
          format: validated.format,
          count: validated.count,
          ...(studioProfile ? { studio_profile: studioProfile } : {}),
          ...(source ? { source_job_id: source } : {}),
          ...(maskDigest ? { mask_sha256: maskDigest } : {}),
          ...(expectedSourceHash ? { source_sha256: expectedSourceHash } : {}),
          references: inputs.map((reference) => ({
            mime: reference.media_type,
            sha256: sha256Hex(Buffer.from(reference.data_base64, "base64"))
          }))
        })
      );
      const parameters = {
        ...(studioProfile ? { studio_profile: studioProfile } : {}),
        ...(source ? { source_job_id: source } : {}),
        ...(maskDigest ? { mask_sha256: maskDigest } : {}),
        ...(referenceSourceHash ? { source_sha256: referenceSourceHash } : {}),
        prompt_sha256: sha256Hex(trimmed),
        prompt_length: trimmed.length,
        size: validated.size,
        aspect_ratio: validated.aspect_ratio,
        quality: validated.quality,
        format: validated.format,
        count: validated.count
      };
      return this.submit(
        ownerId,
        "image",
        consent,
        {
          client_request_id: clientRequestId,
          request_fingerprint: fingerprint,
          parameters
        },
        async (signal) => ({
          binary: await (inputs.length
            ? this.adapter!.editImage!(trimmed, inputs, "gpt-image-1", signal, {
                size: validated.size,
                quality: validated.quality,
                format: validated.format,
                ...(mask ? { mask } : {})
              })
            : this.adapter!.generateImage(trimmed, "gpt-image-1", signal, {
                size: validated.size,
                quality: validated.quality,
                format: validated.format
              }))
        }),
        editing ? 120_000 : this.executionTimeoutMs,
        source
          ? () => {
              const job = this.get(source, ownerId);
              const asset = job?.kind === "image" ? this.asset(source, ownerId) : null;
              if (!asset) throw new Error("MEDIA_SOURCE_NOT_FOUND");
              if (
                asset.bytes.length > CHAT_ATTACHMENT_LIMITS.imageBytes ||
                (asset.mime !== "image/png" && asset.mime !== "image/jpeg")
              )
                throw new Error("IMAGE_REFERENCES_INVALID");
              if (mask && (asset.mime !== "image/png" || !imageMaskMatches(mask, asset.bytes)))
                throw new Error("IMAGE_MASK_INVALID");
              if (mask) {
                const sourceHash = sha256Hex(asset.bytes);
                if (expectedSourceHash && sourceHash !== expectedSourceHash)
                  throw new Error("IMAGE_SOURCE_CHANGED");
                Object.assign(parameters, { source_sha256: sourceHash });
              }
              const reference: ChatImageAttachment = {
                kind: "image",
                name: `source.${asset.extension}`,
                media_type: asset.mime,
                data_base64: asset.bytes.toString("base64")
              };
              if (!isValidChatAttachments([reference, ...inputs]))
                throw new Error("IMAGE_REFERENCES_INVALID");
              inputs.unshift(reference);
            }
          : undefined,
        false,
        studioImage
      );
    }

    if (trimmed.length > 4096) throw new MediaCapabilityError("SPEECH_TEXT_TOO_LONG");
    const validatedSpeech = validateSpeechParameters(route, requestOptions);
    const fingerprint = sha256Hex(
      JSON.stringify({
        kind: "speech",
        text: trimmed,
        voice: validatedSpeech.voice,
        format: validatedSpeech.format,
        speed: validatedSpeech.speed
      })
    );
    return this.submit(
      ownerId,
      "speech",
      consent,
      {
        client_request_id: clientRequestId,
        request_fingerprint: fingerprint,
        parameters: {
          text_sha256: sha256Hex(trimmed),
          text_length: trimmed.length,
          voice: validatedSpeech.voice,
          format: validatedSpeech.format,
          speed: validatedSpeech.speed
        }
      },
      async (signal) => ({
        binary: await this.adapter!.speak(trimmed, "gpt-4o-mini-tts", signal, {
          voice: validatedSpeech.voice,
          format: validatedSpeech.format,
          speed: validatedSpeech.speed
        })
      })
    );
  }

  enqueueTranscription(
    ownerId: string,
    bytes: Uint8Array,
    mime: AudioMime,
    consent: boolean,
    requestOptions: EnqueueTranscriptionRequest = {}
  ): MediaJob {
    this.check("transcription", consent, ownerId);
    const clientRequestId = normalizeClientRequestId(requestOptions.client_request_id);
    if (!bytes.length || bytes.length > MAX_RECORDING_BYTES) throw new Error("AUDIO_SIZE_INVALID");
    const route = this.registry.route("transcription");
    let validated: ReturnType<typeof validateTranscriptionParameters>;
    try {
      validated = validateTranscriptionParameters(route, {
        mime,
        language: requestOptions.language,
        duration_seconds: requestOptions.duration_seconds
      });
    } catch (error) {
      if (error instanceof MediaCapabilityError) {
        if (error.reason === "TRANSCRIPTION_MIME_UNSUPPORTED") {
          throw new Error("AUDIO_FORMAT_INVALID", { cause: error });
        }
        if (error.reason === "TRANSCRIPTION_DURATION_INVALID") {
          throw new Error("AUDIO_DURATION_INVALID", { cause: error });
        }
      }
      throw error;
    }
    if (!verifyAudioRecordingSignature(bytes, validated.mime)) {
      throw new Error("AUDIO_FORMAT_INVALID");
    }
    const wavDuration = validated.mime === "audio/wav" ? estimateWavDurationSeconds(bytes) : null;
    if (wavDuration !== null && wavDuration > MAX_RECORDING_DURATION_SECONDS) {
      throw new Error("AUDIO_DURATION_INVALID");
    }
    if (validated.mime === "audio/wav" && wavDuration === null)
      throw new Error("AUDIO_FORMAT_INVALID");
    const resolvedDuration = validated.duration_seconds ?? wavDuration;
    const audioSha256 = sha256Hex(bytes);
    const fingerprint = sha256Hex(
      JSON.stringify({
        kind: "transcription",
        audio_sha256: audioSha256,
        mime: validated.mime,
        language: validated.language
      })
    );
    // Copy only into bounded transient memory, NEVER write the microphone recording to storage.
    const recording = Uint8Array.from(bytes);
    return this.submit(
      ownerId,
      "transcription",
      consent,
      {
        client_request_id: clientRequestId,
        request_fingerprint: fingerprint,
        language: validated.language,
        duration_seconds: resolvedDuration,
        parameters: {
          audio_sha256: audioSha256,
          audio_bytes: recording.byteLength,
          mime: validated.mime,
          ...(validated.language ? { language: validated.language } : {}),
          ...(resolvedDuration !== null ? { duration_seconds: resolvedDuration } : {})
        }
      },
      async (signal) => {
        if (this.adapter!.transcribeWithUsage) {
          const result = await this.adapter!.transcribeWithUsage(
            recording,
            validated.mime,
            "gpt-4o-mini-transcribe",
            signal,
            { language: validated.language }
          );
          return {
            text: result.text,
            language: result.language ?? validated.language,
            duration_seconds: result.duration_seconds ?? resolvedDuration,
            ...(result.usage ? { usage: result.usage } : {})
          };
        }
        return {
          text: await this.adapter!.transcribe(
            recording,
            validated.mime,
            "gpt-4o-mini-transcribe",
            signal,
            { language: validated.language }
          ),
          language: validated.language,
          duration_seconds: resolvedDuration
        };
      }
    );
  }

  private async execute(
    job: MediaJob,
    controller: AbortController,
    work: (signal: AbortSignal) => Promise<{
      binary?: GeneratedBinary;
      text?: string;
      language?: string | null;
      duration_seconds?: number | null;
      usage?: CanonicalMediaUsage;
    }>,
    timeoutMs: number
  ): Promise<void> {
    const store = this.store!;
    // Persistence/check hooks must not throw from watchdog callbacks or escape settlement.
    const transition = (...args: Parameters<MediaFileStore["transition"]>): MediaJob | null => {
      try {
        return store.transition(...args);
      } catch {
        return null;
      }
    };
    const isEmergencyStopped = (): boolean => {
      try {
        return this.emergencyStopped();
      } catch {
        return true;
      }
    };
    const isOwnerActive = (): boolean => {
      try {
        return this.ownerActive(job.owner_id);
      } catch {
        return false;
      }
    };
    let timedOut = false;
    let emergencyAborted = false;
    const timeout = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      transition(job.id, job.owner_id, "failed", "timeout");
      controller.abort(new Error("TIMEOUT"));
    }, timeoutMs);
    timeout.unref?.();
    const fenceMonitor = setInterval(() => {
      if (controller.signal.aborted) return;
      if (isEmergencyStopped()) {
        emergencyAborted = true;
        transition(job.id, job.owner_id, "failed", "EMERGENCY_STOP");
        controller.abort(new Error("EMERGENCY_STOP"));
      } else if (this.closedOwners.has(job.owner_id) || !isOwnerActive()) {
        transition(job.id, job.owner_id, "cancelled");
        controller.abort(new Error("OWNER_INACTIVE"));
      }
    }, FENCE_POLL_MS);
    fenceMonitor.unref?.();

    let dispatched = false;
    let reserved = false;
    let ledgerSettled = false;
    try {
      if (isEmergencyStopped()) {
        transition(job.id, job.owner_id, "failed", "EMERGENCY_STOP");
        return;
      }
      if (controller.signal.aborted || this.closedOwners.has(job.owner_id) || !isOwnerActive()) {
        transition(job.id, job.owner_id, "cancelled");
        return;
      }
      const localAssembly = job.kind === "video" && job.provider === "local-ffmpeg";
      const budget = this.budget;
      const model = job.model;
      if (!localAssembly) {
        if (!model || !budget) throw new Error("BUDGET_UNAVAILABLE");
        await budget.reserve({
          ownerId: job.owner_id,
          operationId: job.id,
          kind: job.kind,
          model,
          ...(job.kind === "sfx" || job.kind === "music" || job.kind === "video"
            ? { provider: job.provider! }
            : {})
        });
        reserved = true;
        store.budget(job.id, job.owner_id, "reserved");
      }
      if (isEmergencyStopped()) {
        transition(job.id, job.owner_id, "failed", "EMERGENCY_STOP");
        return;
      }
      if (
        controller.signal.aborted ||
        this.closedOwners.has(job.owner_id) ||
        !isOwnerActive() ||
        !transition(job.id, job.owner_id, "running", null, "dispatch_started")
      ) {
        transition(job.id, job.owner_id, "cancelled");
        return;
      }
      dispatched = true;
      const output = await work(controller.signal);
      if (isEmergencyStopped() || emergencyAborted) {
        transition(job.id, job.owner_id, "failed", "EMERGENCY_STOP");
        return;
      }
      if (timedOut) {
        transition(job.id, job.owner_id, "failed", "timeout");
        return;
      }
      if (
        controller.signal.aborted ||
        this.closedOwners.has(job.owner_id) ||
        !isOwnerActive() ||
        store.get(job.id, job.owner_id)?.status !== "running"
      ) {
        transition(job.id, job.owner_id, "cancelled");
        return;
      }
      if (localAssembly && output.binary) {
        store.complete(job.id, job.owner_id, output.binary, "none");
        return;
      }
      if (!budget) throw Error("BUDGET_UNAVAILABLE");
      const usage = canonicalUsage(output.usage ?? output.binary?.usage);
      // Canonical provider evidence alone allows reconciliation. No fake token-price conversion.
      if (usage) {
        await budget.reconcile({ ownerId: job.owner_id, operationId: job.id, usage });
        ledgerSettled = true;
        store.budget(job.id, job.owner_id, "reconciled");
      } else {
        await budget.uncertain({
          ownerId: job.owner_id,
          operationId: job.id,
          reason: "NO_CANONICAL_USAGE"
        });
        ledgerSettled = true;
        store.budget(job.id, job.owner_id, "uncertain");
      }
      if (isEmergencyStopped() || emergencyAborted) {
        transition(job.id, job.owner_id, "failed", "EMERGENCY_STOP");
        return;
      }
      if (
        controller.signal.aborted ||
        this.closedOwners.has(job.owner_id) ||
        !isOwnerActive() ||
        store.get(job.id, job.owner_id)?.status !== "running"
      ) {
        transition(job.id, job.owner_id, "cancelled");
        return;
      }
      if (job.kind === "transcription" && typeof output.text === "string") {
        store.completeTranscript(
          job.id,
          job.owner_id,
          output.text,
          usage ? "reconciled" : "uncertain",
          {
            language: output.language,
            duration_seconds: output.duration_seconds,
            usage: usage ?? null
          }
        );
      } else if (output.binary && job.kind !== "transcription") {
        const binaryWithUsage = usage ? { ...output.binary, usage } : output.binary;
        store.complete(job.id, job.owner_id, binaryWithUsage, usage ? "reconciled" : "uncertain");
      } else {
        throw new MediaProviderError("INVALID_ASSET", "Invalid media result", {
          normalizedCode: "corrupt_response"
        });
      }
    } catch (error) {
      if (emergencyAborted || isEmergencyStopped()) {
        transition(job.id, job.owner_id, "failed", "EMERGENCY_STOP");
      } else if (
        timedOut ||
        (error instanceof MediaProviderError && error.normalizedCode === "timeout")
      ) {
        transition(job.id, job.owner_id, "failed", "timeout");
      } else if (controller.signal.aborted) {
        transition(job.id, job.owner_id, "cancelled", null);
      } else if (error instanceof MediaCapabilityError) {
        transition(job.id, job.owner_id, "failed", "capability_unavailable");
      } else if (error instanceof MediaProviderError) {
        transition(job.id, job.owner_id, "failed", error.normalizedCode);
      } else if (
        (error as { code?: unknown } | null)?.code === "USAGE_LIMIT_EXCEEDED" ||
        (error instanceof Error && error.message === "MEDIA_LIMIT")
      ) {
        transition(job.id, job.owner_id, "failed", "USAGE_LIMIT_EXCEEDED");
      } else if (
        error instanceof Error &&
        ["VIDEO_CLIPS_INCOMPATIBLE", "VIDEO_ASSEMBLY_LIMIT", "MEDIA_SOURCE_NOT_FOUND"].includes(
          error.message
        )
      ) {
        transition(job.id, job.owner_id, "failed", error.message);
      } else if (error instanceof Error && error.message === "CORRUPT_MEDIA_BINARY") {
        transition(job.id, job.owner_id, "failed", "corrupt_response");
      } else if (error instanceof Error && error.message === "MEDIA_TYPE_MISMATCH") {
        transition(job.id, job.owner_id, "failed", "invalid_mime");
      } else {
        transition(job.id, job.owner_id, "failed", "MEDIA_FAILURE");
      }
    } finally {
      if (reserved && !ledgerSettled) {
        try {
          await this.budget?.uncertain({
            ownerId: job.owner_id,
            operationId: job.id,
            reason: dispatched ? "DISPATCH_OUTCOME_UNKNOWN" : "RESERVED_BEFORE_DISPATCH"
          });
          ledgerSettled = true;
          store.budget(job.id, job.owner_id, "uncertain");
        } catch {
          /* Keep reserved hold; never claim refund. */
        }
      }
      clearTimeout(timeout);
      clearInterval(fenceMonitor);
      this.running.delete(job.id);
    }
  }

  cancel(id: string, ownerId: string): MediaJob | null {
    const job = this.get(id, ownerId);
    if (!job) return null;
    if (job.status === "queued" || job.status === "running") {
      this.running.get(id)?.controller.abort();
      return this.store?.transition(id, ownerId, "cancelled") ?? this.get(id, ownerId);
    }
    return job;
  }

  /** Explicit deletion; cancelling alone preserves history and accounting. */
  // The async service contract immediately fences late writes by removing the owned job.
  // eslint-disable-next-line @typescript-eslint/require-await
  async delete(id: string, ownerId: string): Promise<boolean> {
    if (!this.get(id, ownerId)) return false;
    this.cancel(id, ownerId);
    return this.store?.delete(id, ownerId) ?? false;
  }

  /** Fences future dispatch and commits, aborts in-flight tasks, never releases usage holds. */
  async quiesce(ownerId: string): Promise<void> {
    this.closedOwners.add(ownerId);
    const tasks: Promise<void>[] = [];
    for (const [id, active] of this.running)
      if (active.owner === ownerId) {
        active.controller.abort();
        this.store?.transition(id, ownerId, "cancelled");
        tasks.push(active.task);
      }
    // Wait briefly for cooperative clients. A provider may ignore abort and still
    // bill after this wait; its reservation remains counted until reconciliation.
    // The owner fence and this task's aborted signal prevent eventual file writes.
    // Keep the task tracked so late settlement can mark its hold uncertain.
    if (!tasks.length) return;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(tasks),
        new Promise<void>((resolve) => {
          deadline = setTimeout(resolve, QUIESCE_DRAIN_MS);
        })
      ]);
    } finally {
      if (deadline) clearTimeout(deadline);
    }
  }

  resume(ownerId: string): void {
    if (!this.closed) this.closedOwners.delete(ownerId);
  }

  storyboard(ownerId: string, change?: StudioStoryboardChange): StudioStoryboard {
    if (!this.store || this.closed || this.closedOwners.has(ownerId) || !this.ownerActive(ownerId))
      throw Error("STORYBOARD_UNAVAILABLE");
    return change
      ? updateStoryboard(this.store.directory, ownerId, change, (scene, clipId) => {
          const clip = this.get(clipId, ownerId);
          if (clip?.kind !== "video" || clip.status !== "done" || clip.asset?.mime !== "video/mp4")
            throw Error("MEDIA_SOURCE_NOT_FOUND");
          if (
            !scene.accepted_version ||
            clip.parameters?.scene_id !== scene.id ||
            clip.parameters.scene_version !== scene.accepted_version
          )
            throw Error("STORYBOARD_CONFLICT");
          if (!this.asset(clipId, ownerId)) throw Error("MEDIA_SOURCE_NOT_FOUND");
        })
      : (readStoryboard(this.store.directory, ownerId) ?? emptyStoryboard());
  }

  exportOwner(ownerId: string): {
    jobs: MediaJob[];
    storyboard?: StudioStoryboard;
    assets: Array<{
      id: string;
      url: string;
      mime: string;
      bytes: number;
      sha256: string | null;
      auth: "owner_session";
    }>;
  } {
    const jobs = this.list(ownerId);
    const storyboard = this.store && readStoryboard(this.store.directory, ownerId);
    return {
      jobs,
      ...(storyboard ? { storyboard } : {}),
      assets: jobs
        .filter((job) => job.status === "done" && job.asset && this.asset(job.id, ownerId))
        .map((job) => ({
          id: job.id,
          url: `/api/v1/media/assets/${job.id}?download=1`,
          mime: job.asset!.mime,
          bytes: job.asset!.bytes,
          sha256: job.asset!.sha256 ?? null,
          auth: "owner_session" as const
        }))
    };
  }

  /** Caller must quiesce owner before invoking; usage ledger is deliberately untouched. */
  async deleteOwner(ownerId: string): Promise<{ deleted_jobs: number }> {
    await this.quiesce(ownerId);
    if (this.store) deleteStoryboard(this.store.directory, ownerId);
    return { deleted_jobs: this.store?.deleteOwner(ownerId) ?? 0 };
  }

  stop(): void {
    this.closed = true;
    for (const [id, active] of this.running) {
      active.controller.abort();
      this.store?.transition(id, active.owner, "cancelled");
    }
  }
}
