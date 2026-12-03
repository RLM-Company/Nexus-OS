import { expect, test } from "@playwright/test";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
test("Studio sends uploaded reference bytes once and can prepare the result for another edit", async ({
  page
}) => {
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          image_generation: {
            ready: true,
            constraints: {
              sizes: ["1024x1024", "1536x1024", "1024x1536"],
              aspectRatios: ["1:1", "3:2", "2:3"],
              qualities: ["low", "medium", "high", "auto"],
              formats: ["png", "jpeg", "webp"],
              maxCount: 1,
              maxPromptLength: 2000,
              supportsReferenceImage: false
            }
          },
          image_editing: { ready: true }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [] } }));
  await page.goto("/?surface=images");
  const png = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 16;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "white";
      context.fillRect(0, 0, 16, 16);
      context.fillStyle = "black";
      context.fillRect(4, 4, 8, 8);
      return canvas.toDataURL("image/png").split(",")[1]!;
    }),
    "base64"
  );
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({ contentType: "image/png", body: png })
  );
  let calls = 0;
  await page.route("**/api/v1/media/images", async (route) => {
    calls++;
    expect(route.request().headers()["x-kosmora-media-consent"]).toBe("explicit");
    const body = route.request().postDataJSON();
    expect(body.explicit_paid_consent).toBe(true);
    expect(body.client_request_id).toMatch(/^[a-f0-9-]{36}$/);
    expect(route.request().headers()["idempotency-key"]).toBe(body.client_request_id);
    expect(body.references).toHaveLength(1);
    expect(body.references[0]).toEqual({
      kind: "image",
      name: "reference.png",
      media_type: "image/png",
      data_base64: png.toString("base64")
    });
    await route.fulfill({
      status: 202,
      json: {
        id,
        kind: "image",
        status: "done",
        error_code: null,
        created_at: new Date().toISOString(),
        asset: { mime: "image/png", extension: "png", bytes: png.length }
      }
    });
  });
  await page
    .getByLabel("Файлы референсов", { exact: true })
    .setInputFiles({ name: "reference.png", mimeType: "image/png", buffer: png });
  await expect(
    page.getByRole("button", { name: "Убрать референс reference.png", exact: true })
  ).toBeVisible();
  expect(calls).toBe(0);
  await page
    .getByRole("textbox", { name: "Описание изображения", exact: true })
    .fill("Измени изображение: фон серый");
  page.on("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Изменить изображение", exact: true }).click();
  await expect(
    page.getByRole("img", { name: "Сгенерированное изображение", exact: true })
  ).toBeVisible();
  expect(calls).toBe(1);
  await page.getByRole("button", { name: "Продолжить редактирование", exact: true }).click();
  await expect(
    page.getByRole("button", { name: `Убрать референс kosmora-${id}.png`, exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Убрать референс reference.png", exact: true })
  ).toHaveCount(0);
  expect(calls).toBe(1);
  await page.screenshot({ path: "../../qa/image-editing-20261025.png", fullPage: true });
});

test("editing a chat image opens Studio with an owned source without generating automatically", async ({
  page
}) => {
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          image_generation: {
            ready: true,
            constraints: {
              sizes: ["1024x1024", "1536x1024", "1024x1536"],
              aspectRatios: ["1:1", "3:2", "2:3"],
              qualities: ["low", "medium", "high", "auto"],
              formats: ["png", "jpeg", "webp"],
              maxCount: 1,
              maxPromptLength: 2000,
              supportsReferenceImage: false
            }
          },
          image_editing: { ready: true }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [] } }));
  let posted = false;
  await page.route("**/api/v1/media/images", (route) => {
    posted = true;
    return route.fulfill({ status: 500 });
  });
  await page.goto("/");
  const png = Buffer.from(
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 16;
      canvas.height = 16;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "white";
      context.fillRect(0, 0, 16, 16);
      return canvas.toDataURL("image/png").split(",")[1]!;
    }),
    "base64"
  );
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({ contentType: "image/png", body: png })
  );
  let checked = 0;
  await page.route(`**/api/v1/media/jobs/${id}`, (route) => {
    expect(route.request().method()).toBe("GET");
    checked++;
    return route.fulfill({
      json: {
        id,
        kind: "image",
        status: "done",
        error_code: null,
        created_at: new Date().toISOString(),
        asset: { mime: "image/png", extension: "png", bytes: png.length }
      }
    });
  });
  await page.goto(`/?surface=images&reference=${id}`);
  await expect(
    page.getByRole("button", { name: `Убрать референс kosmora-${id}.png`, exact: true })
  ).toBeVisible();
  await expect(page.getByRole("img", { name: "Исходник для правки" })).toHaveAttribute(
    "src",
    "/api/v1/media/assets/" + id
  );
  expect(checked).toBe(1);
  expect(posted).toBe(false);
});

test("Studio downloads the real HTTP job after losing admission and reloading", async ({
  page
}, info) => {
  test.skip(
    process.env.KOSMORA_STUDIO_HTTP_IMAGE_FIXTURE !== "1",
    "Requires the isolated Studio provider transport"
  );
  const { readFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const digest = (data: Buffer) => createHash("sha256").update(data).digest("hex");
  let submissions = 0;
  let id = "";
  await page.route("**/api/v1/media/images", async (route) => {
    submissions++;
    const admitted = await route.fetch();
    expect(admitted.status(), await admitted.text()).toBe(202);
    id = ((await admitted.json()) as { id: string }).id;
    await route.abort("failed");
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/?surface=images");
  await page.getByLabel("Описание изображения", { exact: true }).fill("Синтетическая шкала Studio");
  await page.getByRole("button", { name: "Сгенерировать изображение", exact: true }).click();
  await expect(page.getByText("1024 × 1024 пикселей", { exact: true })).toBeVisible();
  await page.reload();
  const result = page.getByRole("img", { name: "Сгенерированное изображение" });
  await expect(result).toHaveAttribute("src", `/api/v1/media/assets/${id}`);
  await expect
    .poll(() =>
      result.evaluate((node: HTMLImageElement) => [node.naturalWidth, node.naturalHeight])
    )
    .toEqual([1024, 1024]);
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Скачать PNG" }).click();
  const artifact = await download;
  const path = info.outputPath("studio-image.png");
  await artifact.saveAs(path);
  const bytes = await readFile(path);
  const job = await page.request.get(`/api/v1/media/jobs/${id}`);
  expect(await job.json()).toMatchObject({
    id,
    status: "done",
    asset: { mime: "image/png", width: 1024, height: 1024, sha256: digest(bytes) }
  });
  const jobs = await page.request.get("/api/v1/media/jobs");
  expect(
    ((await jobs.json()) as { items: { kind: string; id: string }[] }).items
      .filter(({ kind }) => kind === "image")
      .map(({ id: snapshot }) => snapshot)
  ).toEqual([id]);
  expect(submissions).toBe(1);
});
