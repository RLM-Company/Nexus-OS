import { inflateSync } from "node:zlib";

const sampleCounts = new Map([
  [0, { channels: 1, depths: [1, 2, 4, 8, 16] }],
  [2, { channels: 3, depths: [8, 16] }],
  [3, { channels: 1, depths: [1, 2, 4, 8] }],
  [4, { channels: 2, depths: [8, 16] }],
  [6, { channels: 4, depths: [8, 16] }]
]);
const plain = [[0, 0, 1, 1]] as const;
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2]
] as const;

/** Inflate only the amount of data prescribed by IHDR and validate every row boundary. */
export function hasDecodablePngScanlines(
  bytes: Buffer,
  width: number,
  height: number,
  chunks: Buffer[]
): boolean {
  const depth = bytes[24]!;
  const samples = sampleCounts.get(bytes[25]!);
  const interlace = bytes[28];
  if (
    !samples?.depths.includes(depth) ||
    bytes[26] !== 0 ||
    bytes[27] !== 0 ||
    (interlace !== 0 && interlace !== 1)
  )
    return false;
  const passes = (interlace ? adam7 : plain).flatMap(([x, y, dx, dy]) =>
    width <= x || height <= y
      ? []
      : [
          {
            rowBytes: Math.ceil((Math.ceil((width - x) / dx) * samples.channels * depth) / 8) + 1,
            rows: Math.ceil((height - y) / dy)
          }
        ]
  );
  const length = passes.reduce((total, pass) => total + pass.rows * pass.rowBytes, 0);
  const input = Buffer.concat(chunks);
  try {
    // Node returns both values when info=true; @types/node uses the Buffer-only overload.
    const { buffer, engine } = inflateSync(input, {
      info: true,
      maxOutputLength: length
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    if (buffer.length !== length || engine.bytesWritten !== input.length) return false;
    let offset = 0;
    for (const { rowBytes, rows } of passes) {
      for (let row = 0; row < rows; row++, offset += rowBytes)
        if (buffer[offset]! > 4) return false;
    }
    return true;
  } catch {
    return false;
  }
}
