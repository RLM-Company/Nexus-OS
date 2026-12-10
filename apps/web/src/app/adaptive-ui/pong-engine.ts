/** Fixed-size, local-only Pong simulation. No services or model calls. */
export const WIDTH = 480,
  HEIGHT = 250,
  PADDLE = 54,
  RADIUS = 5;
export type PongState = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  player: number;
  opponent: number;
  score: number;
  opponentScore: number;
};
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
export const newPong = (): PongState => ({
  x: WIDTH / 2,
  y: HEIGHT / 2,
  vx: 170,
  vy: 85,
  player: HEIGHT / 2,
  opponent: HEIGHT / 2,
  score: 0,
  opponentScore: 0
});
export function pongStep(previous: PongState, target: number, elapsed: number): PongState {
  const dt = Number.isFinite(elapsed) ? clamp(elapsed, 0, 0.033) : 0;
  const s = { ...previous };
  s.player = clamp(Number.isFinite(target) ? target : s.player, PADDLE / 2, HEIGHT - PADDLE / 2);
  s.opponent = clamp(
    s.opponent + clamp(s.y - s.opponent, -120 * dt, 120 * dt),
    PADDLE / 2,
    HEIGHT - PADDLE / 2
  );
  s.x += s.vx * dt;
  s.y += s.vy * dt;
  if (s.y < RADIUS) {
    s.y = RADIUS;
    s.vy = Math.abs(s.vy);
  }
  if (s.y > HEIGHT - RADIUS) {
    s.y = HEIGHT - RADIUS;
    s.vy = -Math.abs(s.vy);
  }
  if (s.vx < 0 && s.x <= 24 && previous.x >= 24 && Math.abs(s.y - s.player) < PADDLE / 2 + RADIUS) {
    s.x = 24;
    s.vx = Math.min(340, Math.abs(s.vx) * 1.06);
    s.vy = clamp((s.y - s.player) * 5, -170, 170);
  }
  if (
    s.vx > 0 &&
    s.x >= WIDTH - 24 &&
    previous.x <= WIDTH - 24 &&
    Math.abs(s.y - s.opponent) < PADDLE / 2 + RADIUS
  ) {
    s.x = WIDTH - 24;
    s.vx = -Math.min(340, Math.abs(s.vx) * 1.06);
    s.vy = clamp((s.y - s.opponent) * 5, -170, 170);
  }
  if (s.x < -RADIUS || s.x > WIDTH + RADIUS) {
    const player = s.x > WIDTH + RADIUS;
    return {
      ...newPong(),
      player: s.player,
      opponent: s.opponent,
      vx: player ? -170 : 170,
      score: s.score + Number(player),
      opponentScore: s.opponentScore + Number(!player)
    };
  }
  return s;
}
