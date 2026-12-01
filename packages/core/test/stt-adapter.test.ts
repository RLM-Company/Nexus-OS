import { describe, expect, it } from "vitest";
import type { STTAdapter } from "../src/index.js";
import { WhisperCppSTTAdapter } from "../src/index.js";

describe("STT adapter interface", () => {
  it("whisper.cpp stub reports synthetic without model", () => {
    const adapter = new WhisperCppSTTAdapter();
    expect(adapter.descriptor).toMatchObject({
      kind: "whisper.cpp",
      real: false,
      model: "whisper.cpp (local model required)"
    });
    expect(adapter.descriptor.required_credentials).toContain("whisper.cpp model file");
    expect(adapter.descriptor.required_credentials).toContain("whisper.cpp wasm binary");
  });

  it("whisper.cpp stub reports real with model path", () => {
    const adapter = new WhisperCppSTTAdapter("/models/ggml-base.en.bin");
    expect(adapter.descriptor.real).toBe(true);
    expect(adapter.descriptor.model).toBe("/models/ggml-base.en.bin");
    expect(adapter.descriptor.required_credentials).toEqual([]);
  });

  it("whisper.cpp start without model emits error event", async () => {
    const adapter = new WhisperCppSTTAdapter();
    const events: string[] = [];
    await adapter.start({
      lang: "ru-RU",
      onResult: (event) => events.push(event.type)
    });
    expect(events).toContain("error");
    adapter.stop();
  });

  it("whisper.cpp start with model emits started event", async () => {
    const adapter = new WhisperCppSTTAdapter("/models/ggml-base.en.bin");
    const events: string[] = [];
    await adapter.start({
      lang: "ru-RU",
      onResult: (event) => events.push(event.type)
    });
    expect(events).toContain("started");
    adapter.stop();
  });

  it("whisper.cpp stop deactivates", () => {
    const adapter = new WhisperCppSTTAdapter("/models/ggml-base.en.bin");
    adapter.stop();
    adapter.stop();
  });

  it("STTAdapter type is satisfied by WhisperCppSTTAdapter", () => {
    const adapter: STTAdapter = new WhisperCppSTTAdapter();
    expect(adapter.descriptor.kind).toBe("whisper.cpp");
  });
});
