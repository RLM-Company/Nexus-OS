import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { loadServerConfig } from "@cosmora/config";
import { CanvasArtifactStore, openDatabase, runMigrations } from "@cosmora/db";
import { buildApp } from "../src/app.js";
import { StaticIdentityResolver, LOCAL_DEVELOPMENT_IDENTITY } from "../src/identity.js";
import { parseGameProjectV2 } from "@cosmora/contracts/game-project-v2";
import { parseSiteProject } from "@cosmora/contracts/site-project";

const objLite = [
  "# kosmora-transform:rotation=0.25,0.45;scale=1",
  "# kosmora-render:camera=0,1.5,5,50;light=3,4,5,2;color=#62d9b0;wireframe=0",
  "v 0 0 0",
  "v 1 0 0",
  "v 0 1 0",
  "f 1 2 3"
].join("\n");

function v2Project(game_js: string) {
  return JSON.stringify(
    {
      format: "kosmora.game-project.v2",
      title: "Р›СѓРЅРЅС‹Р№ СЂРѕР±РѕС‚",
      files: {
        scene_html: "<h1>Р›СѓРЅРЅС‹Р№ СЂРѕР±РѕС‚</h1>",
        styles_css: "body{margin:0}",
        game_js
      },
      launch: { runtime: "canvas2d_worker", auto_start: false },
      assets: [],
      scenes: [{ id: "menu", title: "РњРµРЅСЋ", html: "<p>РќР°С‡Р°С‚СЊ</p>" }],
      model: { name: "robot.obj", format: "obj-lite", data: objLite }
    },
    null,
    2
  );
}

function siteProject() {
  return JSON.stringify(
    {
      format: "kosmora.site-project.v1",
      title: "РЎС‚СѓРґРёСЏ СЂРѕР±РѕС‚РѕРІ",
      blocks: [
        { id: "hero", title: "Р“Р»Р°РІРЅР°СЏ", html: "<h1>РџСЂРёРІРµС‚</h1>" },
        { id: "features", title: "Р’РѕР·РјРѕР¶РЅРѕСЃС‚Рё", html: "<p>Р¤СѓРЅРєС†РёРё</p>" }
      ],
      resources: [{ name: "logo.png", media_type: "image/png", data_base64: "aGVsbG8=" }],
      html: "<!doctype html><html><body><h1>РџСЂРёРІРµС‚</h1><p>Р¤СѓРЅРєС†РёРё</p></body></html>"
    },
    null,
    2
  );
}

describe("structured Games/Sites edits on live projects", () => {
  let db: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof buildApp>;
  let foreign: ReturnType<typeof buildApp>;
  let store: CanvasArtifactStore;
  let gameId: string;
  let siteId: string;
  beforeEach(async () => {
    db = openDatabase(":memory:");
    await runMigrations(db);
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES ('p','local-owner','T','ACTIVE','now','now')"
      )
      .run();
    store = new CanvasArtifactStore(db.sqlite);
    const config = loadServerConfig({ NODE_ENV: "test" });
    app = buildApp({ config, database: db, canvasStore: store });
    foreign = buildApp({
      config,
      database: db,
      canvasStore: store,
      identityResolver: new StaticIdentityResolver({
        ...LOCAL_DEVELOPMENT_IDENTITY,
        owner_id: "other-owner"
      })
    });
    gameId = store.create("p", "local-owner", {
      title: "Р›СѓРЅРЅС‹Р№ СЂРѕР±РѕС‚",
      format: "code",
      content: v2Project("game.onUpdate=(dt)=>{x+=1};")
    })!.artifact.id;
    siteId = store.create("p", "local-owner", {
      title: "РЎС‚СѓРґРёСЏ СЂРѕР±РѕС‚РѕРІ",
      format: "code",
      content: siteProject()
    })!.artifact.id;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
    await foreign.close();
    db.close();
  });
  const gameEdit = (id: string, edit: unknown, baseVersion = 1) =>
    app.inject({
      method: "POST",
      url: `/api/v1/projects/p/games/${id}/edits`,
      payload: { base_version: baseVersion, edit }
    });

  it("applies a mechanic fix to the live game project and bumps its version", async () => {
    const fixed = "game.onUpdate=(dt)=>{x+=250*dt};";
    const response = await gameEdit(gameId, { field: "game_js", value: fixed });
    expect(response.statusCode).toBe(200);
    const saved = response.json<{ artifact: { id: string; version: number } }>();
    expect(saved.artifact.id).toBe(gameId);
    expect(saved.artifact.version).toBe(2);
    const project = parseGameProjectV2(store.get("p", "local-owner", gameId)!.revision.content);
    expect(project.files.game_js).toBe(fixed);
    // Everything else stays byte-identical.
    expect(project.files.scene_html).toBe("<h1>Р›СѓРЅРЅС‹Р№ СЂРѕР±РѕС‚</h1>");
    expect(project.model!.data).toBe(objLite);
    // The old version remains readable as history.
    const first = store.getRevision("p", "local-owner", gameId, 1)!;
    expect(parseGameProjectV2(first.content).files.game_js).toBe("game.onUpdate=(dt)=>{x+=1};");
  });

  it("changes one object transform without touching model vertices", async () => {
    const response = await gameEdit(gameId, {
      field: "model_transform",
      name: "robot.obj",
      value: { rotation: "0.9,0.1", scale: "2" }
    });
    expect(response.statusCode).toBe(200);
    const project = parseGameProjectV2(store.get("p", "local-owner", gameId)!.revision.content);
    expect(project.model!.data).toContain("# kosmora-transform:rotation=0.9,0.1;scale=2");
    for (const line of objLite.split("\n"))
      if (line.startsWith("v ") || line.startsWith("f "))
        expect(project.model!.data).toContain(line);
  });

  it("rejects a stale base version with the current version and keeps content", async () => {
    await gameEdit(gameId, { field: "title", value: "Р РѕР±РѕС‚ 2" });
    const stale = await gameEdit(
      gameId,
      { field: "title", value: "РџР°СЂР°Р»Р»РµР»СЊРЅС‹Р№ Р°РіРµРЅС‚" },
      1
    );
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ error: { code: string; currentVersion: number } }>().error).toMatchObject({
      code: "PROJECT_VERSION_CONFLICT",
      currentVersion: 2
    });
    expect(store.get("p", "local-owner", gameId)!.revision.content).toContain("Р РѕР±РѕС‚ 2");
  });

  it("rejects a corrupted asset and leaves the stored project untouched", async () => {
    const before = store.get("p", "local-owner", gameId)!.revision.content;
    const response = await gameEdit(gameId, {
      field: "asset_add",
      value: { name: "sprite.png", media_type: "image/png", data_base64: "not!base64" }
    });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: { reason: string } }>().error.reason).toBe("RESULT_INVALID");
    expect(store.get("p", "local-owner", gameId)!.revision.content).toBe(before);
  });

  it("refuses edits to a corrupted project instead of overwriting it", async () => {
    // A corrupted artifact exists only through direct storage writes: every
    // store.create validates, and revisions are immutable.
    const id = "corrupt-project-id";
    const broken = JSON.parse(v2Project("game.onUpdate=()=>{};")) as {
      assets: Array<{ name: string; media_type: string; data_base64: string }>;
    };
    broken.assets = [{ name: "s.png", media_type: "image/png", data_base64: "zzz" }];
    const content = JSON.stringify(broken, null, 2);
    db.sqlite
      .prepare(
        "INSERT INTO canvas_artifacts(id,project_id,owner_id,title,format,current_version,created_at,updated_at) VALUES (?,'p','local-owner','Р‘РёС‚С‹Р№ РїСЂРѕРµРєС‚','code',1,'now','now')"
      )
      .run(id);
    db.sqlite
      .prepare(
        "INSERT INTO canvas_revisions(artifact_id,version,title,format,content,sha256,source_json,created_at) VALUES (?,1,'Р‘РёС‚С‹Р№ РїСЂРѕРµРєС‚','code',?,?,'{\"kind\":\"manual\"}','now')"
      )
      .run(id, content, createHash("sha256").update(content).digest("hex"));
    const response = await gameEdit(id, { field: "title", value: "x" });
    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: { reason: string } }>().error.reason).toBe(
      "INVALID_GAME_PROJECT_V2"
    );
    // Unknown edit commands are rejected, never applied as silent no-ops.
    const unknown = await gameEdit(gameId, { field: "scene_hierarchy", value: [] });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json<{ error: { reason: string } }>().error.reason).toBe("INVALID_EDIT");
  });

  it("answers 404 to a foreign owner, another format and a missing artifact", async () => {
    expect(
      (
        await foreign.inject({
          method: "POST",
          url: `/api/v1/projects/p/games/${gameId}/edits`,
          payload: { base_version: 1, edit: { field: "title", value: "x" } }
        })
      ).statusCode
    ).toBe(404);
    const html = store.create("p", "local-owner", {
      title: "РќРµ РїСЂРѕРµРєС‚",
      format: "html",
      content: "<!doctype html><html><body>ok</body></html>"
    })!.artifact.id;
    expect((await gameEdit(html, { field: "title", value: "x" })).statusCode).toBe(404);
    expect((await gameEdit("missing-id", { field: "title", value: "x" })).statusCode).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/v1/projects/p/sites/${gameId}/edits`,
          payload: {
            base_version: 1,
            edit: { kind: "block", id: "hero", title: "x", html: "<p>y</p>" }
          }
        })
      ).statusCode
    ).toBe(404);
  });

  it("edits one site block and adds a linked resource preserving the rest", async () => {
    const block = await app.inject({
      method: "POST",
      url: `/api/v1/projects/p/sites/${siteId}/edits`,
      payload: {
        base_version: 1,
        edit: {
          kind: "block",
          id: "features",
          title: "Р’РѕР·РјРѕР¶РЅРѕСЃС‚Рё",
          html: "<p>РћР±РЅРѕРІР»РµРЅРѕ</p>"
        }
      }
    });
    expect(block.statusCode).toBe(200);
    const project = parseSiteProject(store.get("p", "local-owner", siteId)!.revision.content);
    expect(project.blocks[1]!.html).toBe("<p>РћР±РЅРѕРІР»РµРЅРѕ</p>");
    expect(project.blocks[0]!.html).toBe("<h1>РџСЂРёРІРµС‚</h1>");
    expect(project.html).toContain(project.blocks[1]!.html);
    expect(project.html).not.toContain("<p>Р¤СѓРЅРєС†РёРё</p>");
    expect(project.resources).toEqual([
      { name: "logo.png", media_type: "image/png", data_base64: "aGVsbG8=" }
    ]);
    const resource = await app.inject({
      method: "POST",
      url: `/api/v1/projects/p/sites/${siteId}/edits`,
      payload: {
        base_version: 2,
        edit: {
          kind: "resource",
          resource: { name: "photo.webp", media_type: "image/webp", data_base64: "aGVsbG8=" }
        }
      }
    });
    expect(resource.statusCode).toBe(200);
    const updated = parseSiteProject(store.get("p", "local-owner", siteId)!.revision.content);
    expect(updated.resources.map((item) => item.name)).toEqual(["logo.png", "photo.webp"]);
    expect(updated.blocks[1]!.html).toBe("<p>РћР±РЅРѕРІР»РµРЅРѕ</p>");
    // Executable markup and unknown blocks are refused without any change.
    const script = await app.inject({
      method: "POST",
      url: `/api/v1/projects/p/sites/${siteId}/edits`,
      payload: {
        base_version: 3,
        edit: { kind: "block", id: "hero", title: "x", html: "<script>alert(1)</script>" }
      }
    });
    expect(script.statusCode).toBe(400);
    expect(script.json<{ error: { reason: string } }>().error.reason).toBe("RESULT_INVALID");
    const missing = await app.inject({
      method: "POST",
      url: `/api/v1/projects/p/sites/${siteId}/edits`,
      payload: {
        base_version: 3,
        edit: { kind: "block", id: "pricing", title: "x", html: "<p>y</p>" }
      }
    });
    expect(missing.statusCode).toBe(400);
    expect(missing.json<{ error: { reason: string } }>().error.reason).toBe("BLOCK_NOT_FOUND");
    const stale = await app.inject({
      method: "POST",
      url: `/api/v1/projects/p/sites/${siteId}/edits`,
      payload: {
        base_version: 1,
        edit: { kind: "block", id: "hero", title: "x", html: "<p>y</p>" }
      }
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ error: { currentVersion: number } }>().error.currentVersion).toBe(3);
  });
});
