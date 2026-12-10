import { expect, it } from "vitest";
import { HEIGHT, WIDTH, newPong, pongStep } from "./pong-engine";
it("moves the player, bounces and counts points", () => {
  const state = newPong();
  expect(pongStep(state, -100, 0.01).player).toBeGreaterThan(0);
  expect(pongStep({ ...state, y: 1, vy: -150 }, HEIGHT / 2, 0.03).vy).toBeGreaterThan(0);
  expect(
    pongStep({ ...state, x: 25, vx: -170, y: HEIGHT / 2 }, HEIGHT / 2, 0.03).vx
  ).toBeGreaterThan(0);
  expect(pongStep({ ...state, x: WIDTH + 6, vx: 170 }, HEIGHT / 2, 0.03).score).toBe(1);
});
