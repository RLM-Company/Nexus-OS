/** Speech-to-text adapter interface.
 *
 * A real STT provider (e.g. whisper.cpp) implements this interface and is
 * wired into the voice assistant in place of the browser Web Speech API.
 * The adapter is responsible for loading its own model; missing credentials
 * or model files never turn a stub into a real transcription call.
 */
export type STTAdapterKind = string;

export type STTAdapterDescriptor = {
  /** Adapter kind, e.g. "whisper.cpp", "web-speech". */
  kind: STTAdapterKind;
  /** Human-readable model/provider name. */
  model: string;
  /** True only when the adapter performs real transcription. */
  real: boolean;
  /** Credentials or files required before start() can succeed. */
  required_credentials: string[];
};

export type STTResult = {
  /** Final transcript text. */
  text: string;
  /** True when the utterance is complete (not interim). */
  final: boolean;
  /** Language detected, if any. */
  lang?: string;
};

export type STTEvent =
  | { type: "started" }
  | { type: "result"; result: STTResult }
  | { type: "error"; code: string }
  | { type: "stopped" };

/** STT adapter contract. Implementations load a model in start() and emit
 * results via the callback. A stub returns descriptor with real: false. */
export interface STTAdapter {
  readonly descriptor: STTAdapterDescriptor;
  start(input: { lang?: string; onResult: (event: STTEvent) => void }): Promise<void>;
  stop(): void;
}

/** Whisper.cpp STT adapter stub.
 *
 * NOT connected to a real whisper.cpp binary or model: descriptor reports
 * real: false until whisper.cpp wasm + model files are provided. Instantiate
 * with { modelPath } when the model is available locally.
 */
export class WhisperCppSTTAdapter implements STTAdapter {
  readonly descriptor: STTAdapterDescriptor = {
    kind: "whisper.cpp",
    model: "whisper.cpp (local model required)",
    real: false,
    required_credentials: ["whisper.cpp model file", "whisper.cpp wasm binary"]
  };
  #onResult: ((event: STTEvent) => void) | undefined;
  #active = false;

  constructor(private readonly modelPath?: string) {
    if (modelPath) {
      this.descriptor.real = true;
      this.descriptor.model = modelPath;
      this.descriptor.required_credentials = [];
    }
  }

  start(input: { lang?: string; onResult: (event: STTEvent) => void }): Promise<void> {
    if (this.#active) return Promise.resolve();
    this.#onResult = input.onResult;
    this.#active = true;
    if (!this.modelPath) {
      void this.#onResult?.({
        type: "error",
        code: "WHISPER_MODEL_MISSING"
      });
      return Promise.resolve();
    }
    void this.#onResult?.({ type: "started" });
    return Promise.resolve();
  }

  stop(): void {
    this.#active = false;
    this.#onResult = undefined;
  }
}
