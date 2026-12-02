import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const fixtureIds = {
  music: "79ed1063-ba45-4ea9-9df3-ed1f6ae2c11a",
  sfx: "81378a7b-4f0b-49a8-b7b6-150fc12f58fb",
  video: "3814b379-0a6c-4ffe-8d51-49314be90651"
};
const requests = [
  {
    kind: "sfx",
    surface: "sound",
    title: "Звуковые эффекты",
    label: "Описание звукового эффекта",
    action: "Сгенерировать звуковой эффект"
  },
  {
    kind: "music",
    surface: "music",
    title: "Генерация музыки",
    label: "Описание музыки",
    action: "Сгенерировать музыку"
  },
  {
    kind: "video",
    surface: "video",
    title: "Генерация видео",
    label: "Описание сцены",
    action: "Сгенерировать видео"
  }
] as const;

for (const { kind, surface, title, label, action } of requests) {
  test(`${title} requires consent and recovers a completed file after a lost response and reload`, async ({
    page
  }) => {
    const video = kind === "video";
    const asset = await readFile(
      join(__dirname, "../../api/test/fixtures", video ? "studio-clip.mp4" : "studio-effect.mp3")
    );
    const extension = video ? "mp4" : "mp3";
    const mime = video ? "video/mp4" : "audio/mpeg";
    const id = fixtureIds[kind];
    const row = {
      id,
      kind,
      status: "done",
      error_code: null,
      budget_state: "uncertain",
      created_at: "2026-11-27T12:00:00.000Z",
      client_request_id: "",
      asset: { mime, extension, bytes: asset.length }
    };
    const entry = {
      ready: true,
      model: "test-only",
      provider: "fixture",
      reason: null,
      constraints: { minSeconds: 1, maxSeconds: 60 }
    };
    let posts = 0;
    await page.route("**/api/v1/media/capabilities", (route) =>
      route.fulfill({
        json: {
          capabilities: { sound_effects: entry, music_generation: entry, video_generation: entry }
        }
      })
    );
    await page.route("**/api/v1/media/jobs", (route) =>
      route.fulfill({
        json: { items: posts ? [row] : [] }
      })
    );
    await page.route("**/api/v1/media/assets/**", (route) =>
      route.fulfill({
        headers: {
          "content-type": mime,
          ...(route.request().url().endsWith("?download=1")
            ? { "content-disposition": `attachment; filename="fixture.${extension}"` }
            : {})
        },
        body: asset
      })
    );
    await page.route(
      video ? "**/api/v1/media/video" : "**/api/v1/media/creative-audio",
      async (route) => {
        expect(route.request().method()).toBe("POST");
        row.client_request_id = route.request().headers()["idempotency-key"] ?? "";
        expect(row.client_request_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(route.request().postDataJSON()).toMatchObject({
          prompt: "Тестовое описание",
          explicit_paid_consent: true,
          client_request_id: row.client_request_id
        });
        posts++;
        // Provider/network are fixtures. The separate Fastify tests exercise real storage and byte ranges.
        await route.abort("failed");
      }
    );
    await page.goto(`/?surface=${surface}`);
    const panel = page.getByRole("region", { name: title, exact: true });
    const button = panel.getByRole("button", { name: action });
    await expect(button).toBeDisabled();
    await page.getByLabel(label, { exact: true }).fill("Тестовое описание");
    expect(posts).toBe(0);
    await expect(button).toBeDisabled();
    await panel.getByLabel("Разрешаю платный вызов провайдера").check();
    await button.click();
    await expect(panel.getByText("Готово", { exact: true })).toBeVisible();
    const media = panel.locator(video ? "video" : "audio");
    await expect(media).toHaveAttribute("src", `/api/v1/media/assets/${id}`);
    if (video) {
      await expect
        .poll(() => media.evaluate((element) => (element as HTMLVideoElement).videoWidth))
        .toBe(160);
    } else {
      await media.evaluate((element) => (element as HTMLAudioElement).load());
      await expect
        .poll(() => media.evaluate((element) => (element as HTMLAudioElement).duration))
        .toBeGreaterThan(0);
    }
    await page.reload();
    await panel.getByRole("button", { name: new RegExp(extension, "i") }).click();
    await expect(media).toHaveAttribute("src", `/api/v1/media/assets/${id}`);
    const downloading = page.waitForEvent("download");
    await panel.getByRole("link", { name: `Скачать ${extension.toUpperCase()}` }).click();
    const downloaded = await downloading;
    expect(await readFile(await downloaded.path())).toEqual(asset);
    expect(posts).toBe(1);
  });
}

test("assembles accepted scene clips and reopens the downloadable MP4 after an interrupted response", async ({
  page
}) => {
  const bytes = await readFile(join(__dirname, "../../api/test/fixtures/studio-clip.mp4"));
  const sceneIds = ["1daedeb4-5c0d-4324-8eed-1d3c36c8b3f1", "2daedeb4-5c0d-4324-8eed-1d3c36c8b3f2"];
  const clipIds = ["3daedeb4-5c0d-4324-8eed-1d3c36c8b3f3", "4daedeb4-5c0d-4324-8eed-1d3c36c8b3f4"];
  const resultId = "5daedeb4-5c0d-4324-8eed-1d3c36c8b3f5";
  let version = 5;
  const selected: Record<string, string> = { [sceneIds[0]!]: clipIds[0]! };
  let lastOperation: string | null = null;
  const rows = clipIds.map((id, index) => ({
    id,
    kind: "video",
    status: "done",
    error_code: null,
    created_at: "2026-12-01T10:00:00Z",
    asset: { mime: "video/mp4", extension: "mp4", bytes: bytes.length },
    parameters: { scene_id: sceneIds[index], scene_version: 1 }
  }));
  const disappearingClip = { ...rows[0], id: "6daedeb4-5c0d-4324-8eed-1d3c36c8b3f6" };
  const oldResult = {
    ...rows[0],
    id: "7daedeb4-5c0d-4324-8eed-1d3c36c8b3f7",
    parameters: { assembly: true, storyboard_version: version - 1 }
  };
  const olderResult = { ...oldResult, id: "8daedeb4-5c0d-4324-8eed-1d3c36c8b3f8" };
  let posts = 0;
  let showDisappearingClip = true;
  let interrupted = false;
  let requestId: string;
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: { video_assembly: { ready: true, model: null, reason: null, max_clips: 6 } }
      }
    })
  );
  await page.route("**/api/v1/media/storyboard", (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as {
        action: string;
        expected_version: number;
        scene_id: string;
        clip_job_id: string;
        operation_id: string;
      };
      expect(body.action).toBe("select_clip");
      expect(body.expected_version).toBe(version);
      version++;
      selected[body.scene_id] = body.clip_job_id;
      lastOperation = body.operation_id;
    }
    return route.fulfill({
      json: {
        format: "kosmora.storyboard.v1",
        version,
        last_operation_id: lastOperation,
        scenes: sceneIds.map((id, index) => ({
          id,
          accepted_version: 1,
          ...(selected[id] ? { selected_clip_id: selected[id] } : {}),
          revisions: [{ version: 1, description: `Сцена ${index + 1}`, duration_seconds: 5 }]
        }))
      }
    });
  });
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill({
      json: {
        items: posts
          ? [
              {
                ...rows[0],
                id: resultId,
                status: interrupted ? "failed" : "done",
                error_code: interrupted ? "INTERRUPTED" : null,
                asset: interrupted ? null : rows[0]?.asset,
                client_request_id: requestId,
                parameters: { assembly: true, storyboard_version: version, clip_job_ids: clipIds }
              },
              oldResult,
              olderResult,
              ...rows
            ]
          : [oldResult, olderResult, ...rows, ...(showDisappearingClip ? [disappearingClip] : [])]
      }
    })
  );
  await page.route("**/api/v1/media/video-assembly", async (route) => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({
      storyboard_version: version,
      clip_job_ids: clipIds,
      client_request_id: interrupted ? requestId : expect.stringMatching(/^assembly-[0-9a-f]{64}$/)
    });
    requestId = (route.request().postDataJSON() as { client_request_id: string }).client_request_id;
    posts++;
    if (interrupted) {
      interrupted = false;
      return route.fulfill({ status: 202, json: { id: resultId } });
    }
    await route.abort("failed");
  });
  await page.route(`**/api/v1/media/assets/${resultId}**`, (route) =>
    route.fulfill({
      headers: {
        "content-type": "video/mp4",
        ...(route.request().url().endsWith("?download=1")
          ? { "content-disposition": 'attachment; filename="assembly.mp4"' }
          : {})
      },
      body: bytes
    })
  );
  await page.goto("/?surface=video");
  const panel = page.getByRole("region", { name: "Сборка видео" });
  await expect(panel.getByLabel("Клип сцены 1")).toHaveValue(clipIds[0]!);
  await expect(panel.getByLabel("Клип сцены 2")).toHaveValue(clipIds[1]!);
  await panel.getByLabel("Версия сборки").selectOption(olderResult.id);
  await panel.getByLabel("Клип сцены 1").selectOption(disappearingClip.id);
  await expect(panel.getByLabel("Предпросмотр клипа сцены 1")).toHaveAttribute(
    "src",
    `/api/v1/media/assets/${disappearingClip.id}`
  );
  await page.reload();
  await expect(panel.getByLabel("Клип сцены 1")).toHaveValue(disappearingClip.id);
  showDisappearingClip = false;
  await expect(panel.getByLabel("Клип сцены 1")).toHaveValue("");
  await expect(panel.getByRole("button", { name: "Собрать MP4" })).toBeDisabled();
  expect(posts).toBe(0);
  await panel.getByLabel("Клип сцены 1").selectOption(clipIds[0]!);
  await panel.getByRole("button", { name: "Собрать MP4" }).click();
  await expect(panel.getByText("MP4 готов", { exact: true })).toBeVisible();
  await expect(panel.getByLabel("Собранное видео MP4")).toHaveAttribute(
    "src",
    `/api/v1/media/assets/${resultId}`
  );
  await page.reload();
  const player = panel.getByLabel("Собранное видео MP4");
  await expect(player).toHaveAttribute("src", `/api/v1/media/assets/${resultId}`);
  await expect
    .poll(() => player.evaluate((node) => (node as HTMLVideoElement).videoWidth))
    .toBe(160);
  const downloading = page.waitForEvent("download");
  await panel.getByRole("link", { name: "Скачать собранный MP4" }).click();
  expect(await readFile(await (await downloading).path())).toEqual(bytes);
  await panel.getByRole("button", { name: "Открыть MP4" }).click();
  expect(posts).toBe(1);
  interrupted = true;
  await page.reload();
  await panel.getByRole("button", { name: "Продолжить сборку MP4" }).click();
  await expect(panel.getByText("MP4 готов", { exact: true })).toBeVisible();
  expect(posts).toBe(2);
  await expect(panel.getByLabel("Версия сборки").locator("option")).toHaveCount(3);
});
