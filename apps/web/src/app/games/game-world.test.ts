import { describe, it, expect } from "vitest";
import {
  migrateGameProject,
  parseGameProjectV2,
  validateGeneratedGameV2,
  moveWorldPlayer,
  worldGridReachable,
  validGameWav,
  type GameWorld
} from "@cosmora/contracts/game-project-v2";
import { applyV2FieldEdit } from "./game-project-v2-edits";
import { readGameSources } from "./game-project-sources";
const files = [
  { name: "scene.html", content: "<h1>Game</h1>" },
  { name: "styles.css", content: "body{}" },
  { name: "game.js", content: "game.onUpdate=()=>{};" }
];
const legacy = JSON.stringify({ format: "kosmora.game-project.v1", files });
const world: GameWorld = {
  player: { x: -2, z: 0 },
  goal: { x: 2, z: 0 },
  speed: 4,
  floor: "#334155",
  obstacles: [{ id: "wall", x: 0, z: 0, width: 1, depth: 2, height: 1, color: "#64748b" }]
};
describe("Games v2 canonical project", () => {
  it("migrates byte-identical sources and edits only the chosen file", () => {
    const source = migrateGameProject(legacy, "Game");
    expect(readGameSources(source).files).toEqual(files);
    const result = applyV2FieldEdit(source, {
      field: "game_js",
      value: "game.onUpdate=()=>{console.log(1)};"
    });
    if (!result.ok) throw Error(result.error);
    expect(result.project.files.scene_html).toBe(files[0]!.content);
    expect(result.project.files.styles_css).toBe(files[1]!.content);
    expect(result.project.files.game_js).not.toBe(files[2]!.content);
    expect(
      validateGeneratedGameV2([{ name: "game.json", content: source }], "canvas2d_worker").title
    ).toBe("Game");
  });
  it("preserves empty legacy model source and rejects case-colliding resources", () => {
    const project = parseGameProjectV2(migrateGameProject(legacy, "Game"));
    const staticModel = {
      ...project,
      files: { ...project.files, game_js: "", styles_css: "" },
      launch: { runtime: "web3d_sandbox", auto_start: false }
    };
    expect(readGameSources(JSON.stringify(staticModel)).files[1]!.content).toBe("");
    expect(() =>
      parseGameProjectV2(
        JSON.stringify({
          ...project,
          assets: [
            { name: "a.txt", media_type: "text/plain", data_base64: "YQ==" },
            { name: "A.txt", media_type: "text/plain", data_base64: "Yg==" }
          ]
        })
      )
    ).toThrow();
  });
  it("validates world runtime and blocked spawn", () => {
    const p = parseGameProjectV2(migrateGameProject(legacy, "Game"));
    const next = { ...p, world, launch: { runtime: "web3d_sandbox", auto_start: false } };
    expect(parseGameProjectV2(JSON.stringify(next)).world).toEqual(world);
    expect(() =>
      parseGameProjectV2(JSON.stringify({ ...next, world: { ...world, player: { x: 0, z: 0 } } }))
    ).toThrow();
    expect(() =>
      validateGeneratedGameV2([{ name: "game.json", content: JSON.stringify(p) }], "web3d_sandbox")
    ).toThrow();
  });
  it("limits step size, blocks walls and diagnoses reachable paths", () => {
    let p = world.player;
    for (let i = 0; i < 60; i++) p = moveWorldPlayer(world, p, 1, 0, 0.05);
    expect(p.x).toBeLessThan(-0.8);
    expect(worldGridReachable(world)).toBe(true);
    const closed = {
      ...world,
      obstacles: [-6, 0, 6].map((z, i) => ({
        id: "wall" + i,
        x: 0,
        z,
        width: 2,
        depth: 6,
        height: 2,
        color: "#64748b"
      }))
    };
    expect(worldGridReachable(closed)).toBe(false);
  });
});

describe("2D scene data and bounded audio", () => {
  it("preserves entities when updating scene text and rejects out-of-bounds objects", () => {
    const p = parseGameProjectV2(migrateGameProject(legacy, "Game"));
    const entity = {
      id: "hero",
      x: 50,
      y: 50,
      width: 20,
      height: 20,
      color: "#ffffff",
      kind: "player" as const
    };
    p.scenes = [{ id: "one", title: "Level", html: "<p>Level</p>", entities: [entity] }];
    const edited = applyV2FieldEdit(JSON.stringify(p), {
      field: "scene",
      id: "one",
      value: { title: "Updated", html: "<p>Updated</p>" }
    });
    if (!edited.ok) throw Error(edited.error);
    expect(edited.project.scenes[0]?.entities).toEqual([entity]);
    expect(() =>
      parseGameProjectV2(
        JSON.stringify({ ...p, scenes: [{ ...p.scenes[0], entities: [{ ...entity, x: 790 }] }] })
      )
    ).toThrow();
  });
  it("accepts a tiny valid PCM WAV and rejects malformed data", () => {
    const bytes = new Uint8Array(46),
      v = new DataView(bytes.buffer);
    const ascii = (i: number, s: string) => {
      for (const [j, c] of [...s].entries()) bytes[i + j] = c.charCodeAt(0);
    };
    ascii(0, "RIFF");
    v.setUint32(4, 38, true);
    ascii(8, "WAVE");
    ascii(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true);
    v.setUint32(28, 8000, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    ascii(36, "data");
    v.setUint32(40, 2, true);
    expect(validGameWav(bytes)).toBe(true);
    expect(validGameWav(new Uint8Array(46))).toBe(false);
  });
});
