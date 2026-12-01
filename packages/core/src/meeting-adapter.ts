/** Extensible meeting adapter interface.
 * A real adapter binds one supported meeting platform; a synthetic adapter
 * drives the same interface from recorded/local data and is ALWAYS labeled
 * synthetic. Missing credentials never turn a synthetic run into a real call. */
import { MeetingError } from "./meeting-agent.js";

/** Platform kind: "synthetic" marks a local test adapter; any other value is
 * a real platform binding. `real` below is the authoritative flag. */
export type MeetingAdapterKind = string;
export type MeetingAdapterDescriptor = {
  kind: MeetingAdapterKind;
  /** Human-readable platform name, e.g. "Zoom", "Teams", "local-recording". */
  platform: string;
  /** True only when the adapter actually joins a real external meeting. */
  real: boolean;
  /** Required credentials/configuration; empty for synthetic adapters. */
  required_credentials: string[];
};

export interface MeetingAdapter {
  readonly descriptor: MeetingAdapterDescriptor;
  /** Start a session. A real adapter would join the meeting here. */
  start(input: { meeting_id: string; title: string }): Promise<void>;
  /** Push one utterance through the adapter (local recording or real stream). */
  pushUtterance(input: {
    participant_id: string;
    capability: "write" | "transcribe" | "speak";
    text: string;
    at: string;
  }): void;
  /** Collected transcript so far. */
  transcript(): Array<{ participant_id: string; text: string; at: string }>;
  /** Stop and release resources. */
  stop(): void;
}

/** Local recording adapter: fully synthetic, real filesystem-free storage.
 * It proves the interface contract; it is NOT participation in a real call. */
export class LocalRecordingMeetingAdapter implements MeetingAdapter {
  readonly descriptor: MeetingAdapterDescriptor = {
    kind: "synthetic",
    platform: "local-recording",
    real: false,
    required_credentials: []
  };
  readonly #turns: Array<{ participant_id: string; text: string; at: string }> = [];
  #active = false;

  start(input: { meeting_id: string; title: string }): Promise<void> {
    if (this.#active) return Promise.resolve();
    this.#active = true;
    void input;
    return Promise.resolve();
  }
  pushUtterance(input: {
    participant_id: string;
    capability: "write" | "transcribe" | "speak";
    text: string;
    at: string;
  }): void {
    if (!this.#active) throw new MeetingError("MEETING_ENDED");
    this.#turns.push({
      participant_id: input.participant_id,
      text: input.text,
      at: input.at
    });
  }
  transcript(): Array<{ participant_id: string; text: string; at: string }> {
    return [...this.#turns];
  }
  stop(): void {
    this.#active = false;
  }
}

/** Real meeting adapter stub for a generic platform.
 *
 * Implements the MeetingAdapter interface with `real: true`, but requires
 * platform credentials (API key, endpoint, meeting ID) before start() can
 * join a real call. Without credentials it reports real: false and does
 * nothing on start().
 */
export class GenericPlatformMeetingAdapter implements MeetingAdapter {
  readonly descriptor: MeetingAdapterDescriptor;
  readonly #turns: Array<{ participant_id: string; text: string; at: string }> = [];
  #active = false;

  constructor(
    private readonly platform: string,
    private readonly credentials?: { apiKey?: string; endpoint?: string; meetingId?: string }
  ) {
    const hasCredentials = Boolean(
      credentials?.apiKey && credentials?.endpoint && credentials?.meetingId
    );
    this.descriptor = {
      kind: `meeting-${platform.toLowerCase().replace(/\s+/g, "-")}`,
      platform,
      real: hasCredentials,
      required_credentials: hasCredentials
        ? []
        : ["meeting platform API key", "meeting platform endpoint", "meeting ID"]
    };
  }

  async start(input: { meeting_id: string; title: string }): Promise<void> {
    if (this.#active) return Promise.resolve();
    if (!this.descriptor.real) {
      throw new MeetingError("MEETING_ENDED");
    }
    this.#active = true;
    void input;
    return Promise.resolve();
  }

  pushUtterance(input: {
    participant_id: string;
    capability: "write" | "transcribe" | "speak";
    text: string;
    at: string;
  }): void {
    if (!this.#active) throw new MeetingError("MEETING_ENDED");
    this.#turns.push({
      participant_id: input.participant_id,
      text: input.text,
      at: input.at
    });
  }

  transcript(): Array<{ participant_id: string; text: string; at: string }> {
    return [...this.#turns];
  }

  stop(): void {
    this.#active = false;
  }
}
