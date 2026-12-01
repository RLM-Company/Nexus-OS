import { describe, expect, it } from "vitest";
import { SileroVADAdapter, type VADAdapter } from "../src/index.js";

describe("VAD adapter interface", () => {
  it("silero-vad stub reports synthetic without model", () => {
    const adapter = new SileroVADAdapter();
    expect(adapter.descriptor).toMatchObject({
      kind: "silero-vad",
      real: false,
      model: "silero-vad (local model required)"
    });
    expect(adapter.descriptor.required_credentials).toContain("silero-vad model file");
  });

  it("silero-vad stub reports real with model path", () => {
    const adapter = new SileroVADAdapter("/models/silero_vad.onnx");
    expect(adapter.descriptor.real).toBe(true);
    expect(adapter.descriptor.model).toBe("/models/silero_vad.onnx");
    expect(adapter.descriptor.required_credentials).toEqual([]);
  });

  it("silero-vad start without model emits error event", async () => {
    const adapter = new SileroVADAdapter();
    const events: string[] = [];
    await adapter.start({
      onEvent: (event) => events.push(event.type)
    });
    expect(events).toContain("error");
    adapter.stop();
  });

  it("silero-vad start with model emits started event", async () => {
    const adapter = new SileroVADAdapter("/models/silero_vad.onnx");
    const events: string[] = [];
    await adapter.start({
      onEvent: (event) => events.push(event.type)
    });
    expect(events).toContain("started");
    adapter.stop();
  });

  it("silero-vad processAudio is a no-op without model", async () => {
    const adapter = new SileroVADAdapter();
    await adapter.start({ onEvent: () => undefined });
    const samples = new Int16Array(160);
    expect(() => adapter.processAudio({ samples })).not.toThrow();
    adapter.stop();
  });

  it("silero-vad stop deactivates", () => {
    const adapter = new SileroVADAdapter("/models/silero_vad.onnx");
    adapter.stop();
    adapter.stop();
  });

  it("VADAdapter type is satisfied by SileroVADAdapter", () => {
    const adapter: VADAdapter = new SileroVADAdapter();
    expect(adapter.descriptor.kind).toBe("silero-vad");
  });
});
