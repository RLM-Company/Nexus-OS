import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, value: Buffer) {
  const part = Buffer.concat([Buffer.from(type, "ascii"), value]);
  const bytes = Buffer.alloc(part.length + 8);
  bytes.writeUInt32BE(value.length);
  part.copy(bytes, 4);
  bytes.writeUInt32BE(crc32(part), part.length + 4);
  return bytes;
}

export function installStudioImageTransport() {
  const span = 1024;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(span);
  header.writeUInt32BE(span, 4);
  header[8] = 8;
  const pixels = Buffer.alloc((span + 1) * span);
  for (let y = 0; y < span; y++) {
    for (let x = 0; x < span; x++) pixels[y * (span + 1) + x + 1] = Math.floor((x + y) / 8) % 256;
  }
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0))
  ]);
  const previous = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== "https://api.openai.com") {
      if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
        return previous(input, { ...init, redirect: "error" });
      return Promise.reject(Error("External fetch disabled in synthetic image fixture"));
    }
    if (url.pathname !== "/v1/images/generations" || init?.method !== "POST")
      return Promise.reject(Error("Unexpected synthetic image endpoint"));
    return Promise.resolve(
      Response.json({
        data: [{ b64_json: png.toString("base64") }],
        usage: { input_tokens: 8, output_tokens: 8, total_tokens: 16 }
      })
    );
  };
}
