/**
 * Additive extension for richer Games projects (assets, scenes, launch settings,
 * lightweight 3D models). This is a NEW format; `kosmora.game-project.v1` stays
 * unchanged and keeps validating/executing exactly as before.
 *
 * INTEGRATION: owned by Codex. This file is additive and exported from the
 * package root. It grants no new permissions: every field is inert structured
 * data, the runtime still executes untrusted code only in the isolated Worker.
 */
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { parseGameProject, validateGameProjectFiles } from "./game-project.js";

export const GAME_PROJECT_V2_FORMAT = "kosmora.game-project.v2" as const;
export const GAME_PROJECT_V2_MAX_BYTES = 512 * 1024;
export const GAME_ASSET_MAX_BYTES = 128 * 1024;
export const GAME_MODEL_MAX_BYTES = 128 * 1024;

const boundedString = (max: number) => Type.String({ maxLength: max });
const asset = Type.Object(
  {
    name: Type.String({ pattern: "^[A-Za-z0-9._-]{1,80}$", minLength: 1 }),
    media_type: Type.Union([
      Type.Literal("image/png"),
      Type.Literal("image/jpeg"),
      Type.Literal("image/webp"),
      Type.Literal("text/plain"),
      Type.Literal("audio/wav")
    ]),
    // Base64 only. No external URLs, no data fetched at runtime.
    data_base64: Type.String({
      pattern: "^[A-Za-z0-9+/]+={0,2}$",
      maxLength: GAME_ASSET_MAX_BYTES * 2
    })
  },
  { additionalProperties: false }
);

const WorldPoint = Type.Object(
  { x: Type.Number({ minimum: -9, maximum: 9 }), z: Type.Number({ minimum: -9, maximum: 9 }) },
  { additionalProperties: false }
);
export const GameWorldSchema = Type.Object(
  {
    player: WorldPoint,
    goal: WorldPoint,
    obstacles: Type.Array(
      Type.Object(
        {
          id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,60}$" }),
          x: Type.Number({ minimum: -9, maximum: 9 }),
          z: Type.Number({ minimum: -9, maximum: 9 }),
          width: Type.Number({ minimum: 0.5, maximum: 6 }),
          depth: Type.Number({ minimum: 0.5, maximum: 6 }),
          height: Type.Number({ minimum: 0.5, maximum: 4 }),
          color: Type.String({ pattern: "^#[a-fA-F0-9]{6}$" })
        },
        { additionalProperties: false }
      ),
      { maxItems: 32 }
    ),
    speed: Type.Number({ minimum: 1, maximum: 6 }),
    floor: Type.String({ pattern: "^#[a-fA-F0-9]{6}$" })
  },
  { additionalProperties: false }
);
export type GameWorld = Static<typeof GameWorldSchema>;

export const GameEntity2DSchema = Type.Object(
  {
    id: Type.String({ pattern: "^[a-zA-Z0-9_-]{1,60}$" }),
    x: Type.Integer({ minimum: 0, maximum: 799 }),
    y: Type.Integer({ minimum: 0, maximum: 499 }),
    width: Type.Integer({ minimum: 4, maximum: 800 }),
    height: Type.Integer({ minimum: 4, maximum: 500 }),
    color: Type.String({ pattern: "^#[a-fA-F0-9]{6}$" }),
    kind: Type.Union([
      Type.Literal("player"),
      Type.Literal("obstacle"),
      Type.Literal("goal"),
      Type.Literal("decor")
    ])
  },
  { additionalProperties: false }
);
export type GameEntity2D = Static<typeof GameEntity2DSchema>;
export const GameProjectV2Schema = Type.Object(
  {
    format: Type.Literal(GAME_PROJECT_V2_FORMAT),
    title: boundedString(120),
    world: Type.Optional(GameWorldSchema),
    files: Type.Object(
      {
        scene_html: boundedString(64000),
        styles_css: boundedString(64000),
        game_js: boundedString(64000)
      },
      { additionalProperties: false }
    ),
    launch: Type.Object(
      {
        // Worker-based browser game (v1-compatible) or the sandboxed 3D preview.
        runtime: Type.Union([Type.Literal("canvas2d_worker"), Type.Literal("web3d_sandbox")]),
        auto_start: Type.Boolean()
      },
      { additionalProperties: false }
    ),
    // Static sprite/HUD assets embedded as base64. No network fetching.
    assets: Type.Array(asset, { maxItems: 32 }),
    scenes: Type.Array(
      Type.Object(
        {
          id: Type.String({ pattern: "^[A-Za-z0-9_-]{1,60}$" }),
          title: boundedString(120),
          html: boundedString(16000),
          entities: Type.Optional(Type.Array(GameEntity2DSchema, { maxItems: 64 }))
        },
        { additionalProperties: false }
      ),
      { maxItems: 32 }
    ),
    // A single lightweight glTF/OBJ JSON model, inert until the 3D sandbox parses it.
    model: Type.Union([
      Type.Null(),
      Type.Object(
        {
          name: Type.String({ pattern: "^[A-Za-z0-9._-]{1,80}$" }),
          format: Type.Union([Type.Literal("gltf-json"), Type.Literal("obj-lite")]),
          data: boundedString(GAME_MODEL_MAX_BYTES)
        },
        { additionalProperties: false }
      )
    ])
  },
  { additionalProperties: false }
);

export type GameProjectV2 = Static<typeof GameProjectV2Schema>;

export function parseGameProjectV2(source: string): GameProjectV2 {
  const bytes = new TextEncoder().encode(source).length;
  if (!bytes || bytes > GAME_PROJECT_V2_MAX_BYTES) throw Error("INVALID_GAME_PROJECT_V2");
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw Error("INVALID_GAME_PROJECT_V2");
  }
  if (!Value.Check(GameProjectV2Schema, value)) throw Error("INVALID_GAME_PROJECT_V2");
  const project = value;
  let total = 0;
  for (const value of Object.values(project.files)) {
    const bytes = new TextEncoder().encode(value).length;
    total += bytes;
    if (bytes > 64000 || !value.isWellFormed() || value.includes("\0") || total > 128 * 1024)
      throw Error("INVALID_GAME_PROJECT_V2");
  }
  if (project.world) {
    if (
      project.launch.runtime !== "web3d_sandbox" ||
      new Set(project.world.obstacles.map((o) => o.id)).size !== project.world.obstacles.length ||
      !worldPointFree(project.world, project.world.player) ||
      !worldPointFree(project.world, project.world.goal) ||
      Math.hypot(
        project.world.player.x - project.world.goal.x,
        project.world.player.z - project.world.goal.z
      ) < 1
    )
      throw Error("INVALID_GAME_WORLD");
  }
  // Verify canonical base64 shape without decoding to a URL or fetching data.
  if (
    new Set(project.assets.map(({ name }) => name.toLowerCase())).size !== project.assets.length ||
    new Set(project.scenes.map(({ id }) => id)).size !== project.scenes.length
  )
    throw Error("INVALID_GAME_PROJECT_V2");
  for (const scene of project.scenes) {
    const entities = scene.entities ?? [];
    if (
      new Set(entities.map((e) => e.id)).size !== entities.length ||
      entities.some((e) => e.x + e.width > 800 || e.y + e.height > 500)
    )
      throw Error("INVALID_GAME_SCENE");
  }
  for (const a of project.assets) {
    if (a.name === "." || a.name === "..") throw Error("INVALID_GAME_PROJECT_V2");
    const data = a.data_base64;
    if (
      !/^[A-Za-z0-9+/]*={0,2}$/.test(data) ||
      data.length % 4 !== 0 ||
      (data.length * 3) / 4 - (data.match(/=+$/)?.[0].length ?? 0) > GAME_ASSET_MAX_BYTES
    ) {
      throw Error("INVALID_GAME_PROJECT_V2");
    }
    if (
      a.media_type === "audio/wav" &&
      (data.length > 87384 || !validGameWav(Uint8Array.from(atob(data), (c) => c.charCodeAt(0))))
    )
      throw Error("INVALID_GAME_PROJECT_V2");
  }
  return project;
}

export const GAME_PROJECT_V2_INSTRUCTION = `Create a complete project in format ${GAME_PROJECT_V2_FORMAT}: a title, three source strings (scene_html, styles_css, game_js), a launch object, a list of embedded base64 assets, static scenes and optionally one lightweight 3D model. No external URLs, imports, DOM, network or native engines. Assets are inert base64; the host decides how to present them. A 3D model is gltf-json or obj-lite structured data only. Keep everything bounded and self-contained.`;

export function worldPointFree(
  world: GameWorld,
  point: { x: number; z: number },
  radius = 0.32
): boolean {
  return (
    Number.isFinite(point.x) &&
    Number.isFinite(point.z) &&
    Math.abs(point.x) <= 9.5 - radius &&
    Math.abs(point.z) <= 9.5 - radius &&
    !world.obstacles.some(
      (o) =>
        Math.abs(point.x - o.x) < o.width / 2 + radius &&
        Math.abs(point.z - o.z) < o.depth / 2 + radius
    )
  );
}
export function moveWorldPlayer(
  world: GameWorld,
  point: { x: number; z: number },
  dx: number,
  dz: number,
  dt: number
) {
  if (![dx, dz, dt].every(Number.isFinite)) return point;
  const length = Math.max(1, Math.hypot(dx, dz)),
    step = (Math.max(0, Math.min(0.05, dt)) * world.speed) / length;
  const x = { x: point.x + dx * step, z: point.z };
  const next = worldPointFree(world, x) ? x : point;
  const z = { x: next.x, z: next.z + dz * step };
  return worldPointFree(world, z) ? z : next;
}
export function migrateGameProject(source: string, title: string): string {
  const old = parseGameProject(source);
  const get = (name: string) => old.files.find((f) => f.name === name)!.content;
  const project: GameProjectV2 = {
    format: GAME_PROJECT_V2_FORMAT,
    title: title.slice(0, 120).toWellFormed(),
    files: {
      scene_html: get("scene.html"),
      styles_css: get("styles.css"),
      game_js: get("game.js")
    },
    launch: { runtime: "canvas2d_worker", auto_start: false },
    assets: [],
    scenes: [],
    model: null
  };
  const json = JSON.stringify(project, null, 2);
  parseGameProjectV2(json);
  return json;
}
export function validateGeneratedGameV2(
  files: readonly { name: string; content: string }[],
  runtime: "canvas2d_worker" | "web3d_sandbox"
): GameProjectV2 {
  if (files.length !== 1 || files[0]!.name !== "game.json")
    throw Error("INVALID_GAME_PROJECT_RESULT");
  const project = parseGameProjectV2(files[0]!.content);
  validateGameProjectFiles([
    { name: "scene.html", content: project.files.scene_html },
    { name: "styles.css", content: project.files.styles_css },
    { name: "game.js", content: project.files.game_js }
  ]);
  if (project.launch.runtime !== runtime || (runtime === "web3d_sandbox" && !project.world))
    throw Error("INVALID_GAME_WORLD");
  return project;
}
export function gameV2Instruction(runtime: "canvas2d_worker" | "web3d_sandbox"): string {
  return (
    GAME_PROJECT_V2_INSTRUCTION +
    " Return exactly one file game.json containing that JSON, not separate files. All three source strings must be nonempty; combined UTF-8 <=128KiB. launch.runtime must be " +
    runtime +
    ". launch.auto_start=false. " +
    (runtime === "canvas2d_worker"
      ? "Create actual custom playable game.js using game.ctx, game.keys, game.pointer, game.onUpdate(dt), game.onKey(key,down), game.onPointer(pointer). Canvas 800x500. No DOM/network/imports. Omit world. Optional game.getSprite(name) returns a decoded ImageBitmap or undefined; game.getScene(id) returns scene id/title/entities (rectangles x/y/width/height/color/kind) or undefined. game.playSound(name) requests a local WAV sound after user enables audio. Define game logic to consume entities; scene metadata alone is not a game."
      : "Create a data-only playable 3D maze: world={player:{x,z},goal:{x,z},speed:3,floor:'#26313c',obstacles:[{id,x,z,width,depth,height,color:'#65758c'}]}. Coordinates -9..9, dimensions .5..6, height .5..4, max32 obstacles, unique IDs, unobstructed player and goal, reachable goal, movement WASD/arrows. Fixed trusted renderer, game_js is a nonempty explanatory comment, not executed. model:null is supported. Do not claim arbitrary 3D code or physics.")
  );
}

/** Conservative grid reachability diagnostic, not a proof of continuous path existence. */
export function worldGridReachable(world: GameWorld): boolean {
  const size = 37,
    step = 0.5,
    origin = -9;
  const point = (i: number) => ({
    x: origin + (i % size) * step,
    z: origin + Math.floor(i / size) * step
  });
  const nearest = (target: { x: number; z: number }) => {
    let best = -1,
      distance = Infinity;
    for (let i = 0; i < size * size; i++) {
      const p = point(i),
        d = Math.hypot(p.x - target.x, p.z - target.z);
      if (
        d < distance &&
        worldPointFree(world, p) &&
        worldPointFree(world, { x: (p.x + target.x) / 2, z: (p.z + target.z) / 2 })
      ) {
        distance = d;
        best = i;
      }
    }
    return distance <= 0.75 ? best : -1;
  };
  const start = nearest(world.player),
    goal = nearest(world.goal);
  if (start < 0 || goal < 0) return false;
  const queue = [start],
    seen = new Set(queue);
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head]!;
    if (i === goal) return true;
    const row = Math.floor(i / size),
      col = i % size;
    for (const next of [
      col > 0 ? i - 1 : -1,
      col < size - 1 ? i + 1 : -1,
      row > 0 ? i - size : -1,
      row < size - 1 ? i + size : -1
    ]) {
      if (next < 0 || seen.has(next)) continue;
      const a = point(i),
        b = point(next);
      if (
        !worldPointFree(world, b) ||
        !worldPointFree(world, { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 })
      )
        continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

/** Bounded PCM WAV container. No compressed codecs or external resource paths. */
export function validGameWav(bytes: Uint8Array): boolean {
  if (bytes.length < 44 || bytes.length > 65536) return false;
  const ascii = (offset: number) => String.fromCharCode(...bytes.slice(offset, offset + 4));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ascii(0) !== "RIFF" || ascii(8) !== "WAVE" || view.getUint32(4, true) !== bytes.length - 8)
    return false;
  let format = false,
    dataLength = 0,
    block = 0;
  for (let i = 12; i + 8 <= bytes.length;) {
    const n = view.getUint32(i + 4, true);
    if (n > bytes.length - i - 8) return false;
    const kind = ascii(i);
    if (kind === "fmt " && n >= 16) {
      const channels = view.getUint16(i + 10, true),
        rate = view.getUint32(i + 12, true),
        bits = view.getUint16(i + 22, true);
      block = (channels * bits) / 8;
      format =
        view.getUint16(i + 8, true) === 1 &&
        channels >= 1 &&
        channels <= 2 &&
        rate >= 8000 &&
        rate <= 48000 &&
        [8, 16].includes(bits) &&
        view.getUint16(i + 20, true) === block &&
        view.getUint32(i + 16, true) === rate * block;
    }
    if (kind === "data") {
      if (dataLength) return false;
      dataLength = n;
    }
    i += 8 + n + (n % 2);
  }
  return format && dataLength > 0 && block > 0 && dataLength % block === 0;
}
