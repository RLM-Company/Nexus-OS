"use client";
import { useEffect, useRef } from "react";
// Stable fractal dust, sampled once per mount. Camera motion only translates the layers.
function paint(el: HTMLCanvasElement) {
  const ctx = el.getContext("2d");
  if (!ctx) return;
  let seed = 829;
  const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const grid = Float32Array.from({ length: 65536 }, rand);
  function noise(x: number, y: number) {
    const i = Math.floor(x),
      j = Math.floor(y);
    let u = x - i,
      v = y - j;
    u = u * u * (3 - 2 * u);
    v = v * v * (3 - 2 * v);
    const a = (i & 255) + ((j & 255) << 8);
    return (
      (grid[a]! * (1 - u) + grid[(a + 1) & 65535]! * u) * (1 - v) +
      (grid[(a + 256) & 65535]! * (1 - u) + grid[(a + 257) & 65535]! * u) * v
    );
  }
  const w = 840,
    h = 560,
    im = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = x / w,
        v = y / h;
      let f = 0;
      for (let k = 1; k < 256; k *= 2) f += (noise(u * 5 * k, v * 3 * k) - 0.5) / Math.pow(k, 0.68);
      const t = v - 0.89 + u * 0.77 + f * 0.19 + 0.12 * Math.sin(u * 7);
      const a = Math.exp(-t * t * 19),
        b = Math.exp(-t * t * 210);
      const d =
        (0.3 + Math.abs(f + 0.1) * 1.6) *
        (0.25 + a * 0.8 + b * 0.35) *
        (Math.pow(Math.abs(u - 0.48) * 2, 1.5) + 0.17);
      const p = (x + y * w) * 4;
      im.data[p] = 5 + d * (32 + u * 40);
      im.data[p + 1] = 7 + d * (33 - u * 21);
      im.data[p + 2] = 22 + d * (93 - u * 9);
      im.data[p + 3] = 255;
    }
  ctx.putImageData(im, 0, 0);
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  layer.getContext("2d")!.drawImage(el, 0, 0);
  el.width = 2100;
  el.height = 1400;
  ctx.drawImage(layer, 0, 0, 2100, 1400);
  for (let i = 0; i < 8200; i++) {
    const x = rand() * 2100,
      y = rand() * 1400,
      r = 0.25 + rand() ** 7 * 1.24;
    ctx.globalAlpha = 0.13 + rand() ** 2 * 0.8;
    ctx.fillStyle = i % 3 ? "#dcdcff" : "#a5c8ff";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fill();
    if (i % 141 === 0) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, 17);
      g.addColorStop(0, "#f9edff");
      g.addColorStop(0.18, "#947aff88");
      g.addColorStop(1, "#817aff00");
      ctx.fillStyle = g;
      ctx.fillRect(x - 17, y - 17, 34, 34);
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - 0.45, y - 6, 0.9, 12);
      ctx.fillRect(x - 4, y - 0.45, 8, 0.9);
    }
  }
}
export function Stardust({ x, y }: { x: number; y: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (ref.current) paint(ref.current);
  }, []);
  return (
    <div
      className="stellar-sky"
      aria-hidden="true"
      style={{
        transform: "translate(" + Math.tanh(x / 800) * 3 + "%," + Math.tanh(y / 600) * 3 + "%)"
      }}
    >
      <canvas width={840} height={560} ref={ref} />
      <div className="limb" />
    </div>
  );
}
