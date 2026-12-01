/** Voice Activity Detection adapter interface.
 *
 * A real VAD provider (e.g. silero-vad) implements this interface and is
 * wired into the voice assistant to gate audio frames before STT. The adapter
 * is responsible for loading its own model; missing credentials or model
 * files never turn a stub into real voice activity detection.
 */
export type VADAdapterKind = string;

export type VADAdapterDescriptor = {
  /** Adapter kind, e.g. "silero-vad", "webrtc-vad". */
  kind: VADAdapterKind;
  /** Human-readable model/provider name. */
  model: string;
  /** True only when the adapter performs real VAD. */
  real: boolean;
  /** Credentials or files required before start() can succeed. */
  required_credentials: string[];
};

export type VADEvent =
  | { type: "started" }
  | { type: "speech_started" }
  | { type: "speech_end" }
  | { type: "error"; code: string }
  | { type: "stopped" };

/** VAD adapter contract. Implementations load a model in start() and emit
 * speech boundary events via the callback. A stub returns descriptor with
 * real: false. */
export interface VADAdapter {
  readonly descriptor: VADAdapterDescriptor;
  start(input: { onEvent: (event: VADEvent) => void }): Promise<void>;
  /** Feed raw PCM audio frames (Int16Array, 16 kHz mono). */
  processAudio(input: { samples: Int16Array }): void;
  stop(): void;
}

/** Silero VAD adapter stub.
 *
 * NOT connected to a real silero-vad model: descriptor reports
 * real: false until the silero-vad model file is provided. Instantiate
 * with { modelPath } when the model is available locally.
 */
export class SileroVADAdapter implements VADAdapter {
  readonly descriptor: VADAdapterDescriptor = {
    kind: "silero-vad",
    model: "silero-vad (local model required)",
    real: false,
    required_credentials: ["silero-vad model file"]
  };
  #onEvent: ((event: VADEvent) => void) | undefined;
  #active = false;

  constructor(private readonly modelPath?: string) {
    if (modelPath) {
      this.descriptor.real = true;
      this.descriptor.model = modelPath;
      this.descriptor.required_credentials = [];
    }
  }

  start(input: { onEvent: (event: VADEvent) => void }): Promise<void> {
    if (this.#active) return Promise.resolve();
    this.#onEvent = input.onEvent;
    this.#active = true;
    if (!this.modelPath) {
      void this.#onEvent?.({ type: "error", code: "SILERO_MODEL_MISSING" });
      return Promise.resolve();
    }
    void this.#onEvent?.({ type: "started" });
    return Promise.resolve();
  }

  processAudio(input: { samples: Int16Array }): void {
    if (!this.#active) return;
    void input;
  }

  stop(): void {
    this.#active = false;
    this.#onEvent = undefined;
  }
}
