import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseGameProjectV2 } from "@cosmora/contracts/game-project-v2";
import { strFromU8, unzipSync } from "fflate";
import { expect, it } from "vitest";
import { createGodotWorldArchive } from "./godot-world-export";

const fixture = fileURLToPath(new URL("../../../e2e/fixtures/godot/", import.meta.url));
const content = readFileSync(join(fixture, "beacon.json"), "utf8");

it("keeps titles as inert data and exports only the editable world, not browser code", () => {
  const game = parseGameProjectV2(content);
  game.title = 'Test "Flight"';
  game.files.game_js = "browser_only_field";
  const files = unzipSync(createGodotWorldArchive(JSON.stringify(game)));
  expect(JSON.parse(strFromU8(files["world.json"]!))).toEqual({
    title: game.title,
    world: game.world
  });
  expect(strFromU8(files["world.gd"]!)).not.toContain(game.title);
  expect(strFromU8(files["export_presets.cfg"]!)).toContain('platform="Windows Desktop"');
  for (const b of Object.values(files)) expect(strFromU8(b)).not.toContain("browser_only_field");
});
it("refuses a blocked route or impossible start without exporting a broken level", () => {
  const game = parseGameProjectV2(content);
  game.world!.obstacles = [-6, 0, 6].map((z, i) => ({
    id: "barrier" + i,
    x: 0,
    z,
    width: 2,
    height: 1,
    depth: 6,
    color: "#223344"
  }));
  expect(() => createGodotWorldArchive(JSON.stringify(game))).toThrow(
    "GODOT_WORLD_ROUTE_UNCONFIRMED"
  );
  game.world!.player.x = 0;
  expect(() => createGodotWorldArchive(JSON.stringify(game))).toThrow("INVALID_GAME_WORLD");
});

const godot = process.env.KOSMORA_GODOT_BIN;
it.runIf(godot)(
  "exports two revisions and drives both resource packs through physics, save and recovery",
  () => {
    const folder = mkdtempSync(join(tmpdir(), "kosmora-godot-"));
    const run = (args: string[]) =>
      execFileSync(godot!, ["--headless", ...args], {
        cwd: folder,
        timeout: 60000,
        encoding: "utf8",
        env: {
          ...process.env,
          HOME: folder,
          XDG_DATA_HOME: join(folder, "data"),
          XDG_CACHE_HOME: join(folder, "cache"),
          XDG_CONFIG_HOME: join(folder, "config")
        }
      });
    try {
      const ticks: number[] = [];
      for (const speed of [3, 4.5]) {
        const game = parseGameProjectV2(content);
        game.world!.speed = speed;
        if (speed === 3)
          for (const o of game.world!.obstacles) {
            o.height = 0.65;
            o.color = "#29487b";
          }
        const project = join(folder, "world-" + speed);
        mkdirSync(project);
        const archive = createGodotWorldArchive(JSON.stringify(game));
        for (const [name, data] of Object.entries(unzipSync(archive)))
          writeFileSync(join(project, name), data);
        const pack = join(folder, "flight-" + speed + ".pck");
        expect(run(["--path", project, "--", "--studio-smoke"])).toContain(
          "WORLD_OK walls=12 speed=" + speed.toFixed(2)
        );
        run(["--path", project, "--export-pack", "Linux", pack]);
        const drive = (mode: string) =>
          run([
            "--fixed-fps",
            "60",
            "--main-pack",
            pack,
            "--script",
            join(fixture, "check.gd"),
            "--",
            mode
          ]);
        const output = drive("--run");
        expect(output).toContain("COLLISION_OK");
        expect(output).toContain("RESET_OK");
        ticks.push(Number(/ROUTE_OK .*ticks=(\d+)/.exec(output)?.[1]));
        expect(drive("--save-check")).toContain("SAVE_OK");
        expect(drive("--load-check")).toContain("RESTORE_OK");
      }
      expect(ticks[1]).toBeLessThan(ticks[0]!);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  240000
);
