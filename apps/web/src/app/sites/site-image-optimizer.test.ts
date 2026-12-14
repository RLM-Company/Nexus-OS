import { describe, expect, it } from "vitest";
import { readStudioImage, STUDIO_IMAGE_INPUT_MAX, studioImageSize } from "./site-image-optimizer";

function png(width: number, height: number) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

describe("Studio image import bounds", () => {
  it("reads raster dimensions before decoding and rejects oversized images", () => {
    expect(studioImageSize(png(1200, 800))).toEqual({
      mime: "image/png",
      width: 1200,
      height: 800
    });
    expect(() => studioImageSize(png(4096, 4096))).toThrow();
    expect(() => studioImageSize(png(0, 100))).toThrow();
    expect(() =>
      studioImageSize(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))
    ).toThrow();
  });

  it("bounds actual streamed bytes even without Content-Length", async () => {
    const signal = new AbortController().signal;
    expect(await readStudioImage(new Response(new Uint8Array([1, 2, 3])), signal)).toEqual(
      new Uint8Array([1, 2, 3])
    );
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(STUDIO_IMAGE_INPUT_MAX));
        controller.enqueue(new Uint8Array([1]));
        controller.close();
      }
    });
    await expect(readStudioImage(new Response(oversized), signal)).rejects.toThrow("5 МиБ");
    const abort = new AbortController();
    abort.abort();
    await expect(
      readStudioImage(new Response(new Uint8Array([1])), abort.signal)
    ).rejects.toThrow();
  });
});
