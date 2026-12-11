import { createHash, randomUUID } from "node:crypto";
import type { IdentityContext } from "@cosmora/contracts";
import type { MediaAudioMime } from "@cosmora/model-gateway";
import type { MediaService } from "../media/media-service.js";

type Media = Pick<
  MediaService,
  "enqueue" | "enqueueTranscription" | "get" | "cancel" | "capabilities"
>;
type Job = NonNullable<ReturnType<Media["get"]>>;
export type VoiceInput =
  | { kind: "transcription"; mime: MediaAudioMime; audio_base64: string; language?: string }
  | { kind: "speech"; text: string };
type Turn = { fingerprint: string; jobId: string };
type Session = {
  id: string;
  owner: string;
  browserSession: string;
  epoch: number;
  expires: number;
  turns: Map<string, Turn>;
};
export class VoiceError extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(code);
  }
}

/** A future Jarvis adapter receives a reviewed transcript, never a microphone
 * stream, owner credentials or implicit permission to execute a command. */
export type VoiceAssistantHandoff = {
  version: 1;
  session_id: string;
  transcription_job_id: string;
  transcript: string;
  execution_authorized: false;
};

export class VoiceSessions {
  private readonly sessions = new Map<string, Session>();
  constructor(
    private readonly media: Media | undefined,
    private readonly epoch: (owner: string) => number | null,
    private readonly stopped: () => boolean,
    private readonly now = Date.now
  ) {}

  status() {
    const capabilities = this.media?.capabilities();
    return {
      protocol_version: 1,
      mode: "turn_based" as const,
      transcription: capabilities?.transcription ?? { ready: false, reason: "MEDIA_UNAVAILABLE" },
      speech: capabilities?.speech ?? { ready: false, reason: "MEDIA_UNAVAILABLE" },
      assistant: { configured: false, reason: "JARVIS_NOT_CONNECTED" },
      realtime: false,
      max_recording_bytes: 1500000,
      max_recording_seconds: 60,
      live_probe_performed: false
    };
  }

  private owner(identity: IdentityContext) {
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      throw new VoiceError("VOICE_OWNER_REQUIRED", 403);
    const epoch = this.epoch(identity.owner_id);
    if (epoch === null || this.stopped()) throw new VoiceError("VOICE_STOPPED", 409);
    return epoch;
  }

  private discard(session: Session) {
    this.sessions.delete(session.id);
    for (const turn of session.turns.values()) this.media?.cancel(turn.jobId, session.owner);
  }

  private prune() {
    for (const session of this.sessions.values()) {
      if (
        session.expires <= this.now() ||
        this.epoch(session.owner) !== session.epoch ||
        this.stopped()
      )
        this.discard(session);
    }
  }

  create(identity: IdentityContext) {
    this.prune();
    const epoch = this.owner(identity);
    if (
      this.sessions.size >= 256 ||
      [...this.sessions.values()].some((session) => session.owner === identity.owner_id)
    )
      throw new VoiceError("VOICE_SESSION_BUSY", 409);
    const session: Session = {
      id: randomUUID(),
      owner: identity.owner_id,
      browserSession: identity.session_id,
      epoch,
      expires: this.now() + 15 * 60_000,
      turns: new Map()
    };
    this.sessions.set(session.id, session);
    return this.view(session);
  }

  private find(identity: IdentityContext, id: string) {
    this.prune();
    const epoch = this.owner(identity);
    const session = this.sessions.get(id);
    if (
      !session ||
      session.owner !== identity.owner_id ||
      session.browserSession !== identity.session_id ||
      session.epoch !== epoch
    )
      throw new VoiceError("VOICE_SESSION_NOT_FOUND", 404);
    return session;
  }

  private view(session: Session) {
    return {
      session_id: session.id,
      expires_at: new Date(session.expires).toISOString(),
      turns: [...session.turns].map(([request_id, turn]) => ({
        request_id,
        job_id: turn.jobId,
        status: this.media?.get(turn.jobId, session.owner)?.status ?? "unavailable"
      })),
      assistant_configured: false
    };
  }

  get(identity: IdentityContext, id: string) {
    return this.view(this.find(identity, id));
  }

  submit(
    identity: IdentityContext,
    id: string,
    requestId: string,
    input: VoiceInput,
    consent: boolean
  ) {
    const session = this.find(identity, id);
    if (!consent) throw new VoiceError("VOICE_CONSENT_REQUIRED", 403);
    if (!this.media) throw new VoiceError("MEDIA_UNAVAILABLE", 503);
    if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(requestId))
      throw new VoiceError("VOICE_INVALID_REQUEST", 400);
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const previous = session.turns.get(requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new VoiceError("VOICE_CONFLICT", 409);
      const job = this.media.get(previous.jobId, session.owner);
      if (!job) throw new VoiceError("VOICE_JOB_UNAVAILABLE", 409);
      return this.receipt(job);
    }
    if (session.turns.size >= 32) throw new VoiceError("VOICE_TURN_LIMIT", 409);
    for (const turn of session.turns.values()) {
      const job = this.media.get(turn.jobId, session.owner);
      // A missing receipt is not evidence that an earlier dispatch has settled.
      if (!job) throw new VoiceError("VOICE_JOB_UNAVAILABLE", 409);
      if (job.status === "queued" || job.status === "running")
        throw new VoiceError("VOICE_TURN_BUSY", 409);
    }
    const client_request_id = "voice:" + id + ":" + requestId;
    const job =
      input.kind === "transcription"
        ? this.media.enqueueTranscription(
            session.owner,
            Buffer.from(input.audio_base64, "base64"),
            input.mime,
            true,
            { client_request_id, language: input.language }
          )
        : this.media.enqueue(session.owner, "speech", input.text, true, { client_request_id });
    session.turns.set(requestId, { fingerprint, jobId: job.id });
    return this.receipt(job);
  }

  private receipt(job: Job) {
    return { job_id: job.id, kind: job.kind, status: job.status };
  }

  handoff(identity: IdentityContext, id: string, jobId: string): VoiceAssistantHandoff {
    const session = this.find(identity, id);
    if (![...session.turns.values()].some((turn) => turn.jobId === jobId))
      throw new VoiceError("VOICE_JOB_NOT_FOUND", 404);
    const job = this.media?.get(jobId, session.owner);
    if (job?.kind !== "transcription" || job.status !== "done" || !job.transcript?.trim())
      throw new VoiceError("VOICE_TRANSCRIPT_UNAVAILABLE", 409);
    return {
      version: 1,
      session_id: id,
      transcription_job_id: jobId,
      transcript: job.transcript,
      execution_authorized: false
    };
  }

  close(identity: IdentityContext, id: string) {
    this.discard(this.find(identity, id));
    return { closed: true };
  }

  stop() {
    for (const session of this.sessions.values()) this.discard(session);
  }
}
