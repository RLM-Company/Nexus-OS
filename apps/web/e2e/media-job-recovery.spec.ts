import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const imageConstraints = {
  sizes: ["1024x1024", "1536x1024", "1024x1536"],
  aspectRatios: ["1:1", "3:2", "2:3"],
  qualities: ["low", "medium", "high", "auto"],
  formats: ["png", "jpeg", "webp"],
  maxCount: 1,
  maxPromptLength: 2000,
  supportsReferenceImage: false
};
const capabilityResponse = {
  capabilities: {
    image_generation: {
      ready: true,
      model: "gpt-image-1",
      reason: null,
      constraints: imageConstraints
    },
    image_editing: { ready: false, reason: "EDITING_UNAVAILABLE" }
  }
};

test("lost image POST response restores owned job without another paid request", async ({
  page
}) => {
  let posts = 0;
  let accepted: Record<string, unknown> | null = null;
  page.on("dialog", (dialog) => void dialog.accept());
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({ json: capabilityResponse })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill({ json: { items: accepted ? [accepted] : [] } })
  );
  await page.route(`**/api/v1/media/jobs/${jobId}`, (route) => route.fulfill({ json: accepted }));
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5d8AAAAASUVORK5CYII=",
    "base64"
  );
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      headers: { "Content-Disposition": `attachment; filename="kosmora-${jobId}.png"` },
      body: png
    })
  );
  await page.route("**/api/v1/media/images", async (route) => {
    posts++;
    const request = route.request();
    const body = request.postDataJSON();
    expect(body.prompt).toBe("Лунная станция");
    expect(body.aspect_ratio).toBe("3:2");
    expect(body.quality).toBe("high");
    expect(body.format).toBe("png");
    expect(body.client_request_id).toMatch(/^[a-f0-9-]{36}$/);
    expect(request.headers()["idempotency-key"]).toBe(body.client_request_id);
    accepted = {
      id: jobId,
      kind: "image",
      status: "running",
      error_code: null,
      created_at: new Date().toISOString(),
      client_request_id: body.client_request_id,
      parameters: { aspect_ratio: "3:2", quality: "high", format: "png", size: "1536x1024" },
      asset: null
    };
    // The provider received the job but HTTP acknowledgement was lost.
    await route.abort("failed");
  });

  await page.goto("/?surface=images");
  await page.getByLabel("Описание изображения", { exact: true }).fill("Лунная станция");
  await page.getByRole("button", { name: "3:2 · 1536 × 1024" }).click();
  await page.getByLabel("Качество изображения").selectOption("high");
  await page.getByRole("button", { name: "Сгенерировать изображение" }).click();
  await expect(page.getByText("Генерация", { exact: true })).toBeVisible();
  expect(posts).toBe(1);

  await page.reload();
  await expect(page.getByText("Генерация", { exact: true })).toBeVisible();
  expect(posts).toBe(1);

  accepted = {
    ...accepted,
    status: "done",
    asset: { mime: "image/png", extension: "png", bytes: png.length }
  };
  await page.reload();
  await expect(page.getByRole("img", { name: "Сгенерированное изображение" })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Скачать PNG" }).click();
  expect((await download).suggestedFilename()).toBe(`kosmora-${jobId}.png`);
  expect(posts).toBe(1);
});

test("an explicitly cancelled image is never silently restarted", async ({ page }) => {
  let posts = 0;
  let cancels = 0;
  let polling = false;
  let releasePoll: () => void = () => {};
  const late = new Promise<void>((resolve) => {
    releasePoll = resolve;
  });
  const running = {
    id: jobId,
    kind: "image",
    status: "running",
    error_code: null,
    created_at: new Date().toISOString(),
    asset: null
  };
  page.on("dialog", (dialog) => void dialog.accept());
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({ json: capabilityResponse })
  );
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route(`**/api/v1/media/jobs/${jobId}`, async (route) => {
    if (route.request().method() === "DELETE") {
      cancels++;
      return route.fulfill({ json: { ...running, status: "cancelled" } });
    }
    polling = true;
    await late;
    return route.fulfill({ json: running });
  });
  await page.route("**/api/v1/media/images", (route) => {
    posts++;
    return route.fulfill({ status: 202, json: running });
  });
  await page.goto("/?surface=images");
  await page.getByLabel("Описание изображения", { exact: true }).fill("Лунная станция");
  await page.getByRole("button", { name: "Сгенерировать изображение" }).click();
  await expect(page.getByRole("button", { name: "Отменить" })).toBeVisible();
  await expect.poll(() => polling).toBe(true);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(page.getByText("Отменено", { exact: true })).toBeVisible();
  releasePoll();
  await expect(page.getByRole("button", { name: "Отменить" })).toHaveCount(0);
  expect(posts).toBe(1);
  expect(cancels).toBe(1);
});

test("recovery under a different owner shows no prior job or paid POST", async ({ page }) => {
  const previousId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  let posts = 0;
  await page.addInitScript((id) => {
    sessionStorage.setItem("kosmora:media:pending:image", id);
  }, previousId);
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({ json: capabilityResponse })
  );
  // The owner-scoped API correctly returns no jobs for this owner.
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/media/images", (route) => {
    posts++;
    return route.fulfill({ status: 503 });
  });
  await page.goto("/?surface=images");
  await expect(page.getByText(/Предыдущий запуск мог дойти до провайдера/)).toBeVisible();
  await expect(page.getByRole("img", { name: "Сгенерированное изображение" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Проверить историю без запуска" })).toBeVisible();
  expect(posts).toBe(0);
});

test("a completed PNG remains downloadable but edit action requires a live editing capability", async ({
  page
}) => {
  let posts = 0;
  const done = {
    id: jobId,
    kind: "image",
    status: "done",
    error_code: null,
    created_at: new Date().toISOString(),
    asset: { mime: "image/png", extension: "png", bytes: 68 }
  };
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({ json: capabilityResponse })
  );
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [done] } }));
  await page.route("**/api/v1/media/images", (route) => {
    posts++;
    return route.fulfill({ status: 503 });
  });
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/5d8AAAAASUVORK5CYII=",
        "base64"
      )
    })
  );
  await page.goto("/?surface=images");
  await expect(page.getByRole("img", { name: "Сгенерированное изображение" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Скачать PNG" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Продолжить редактирование" })).toHaveCount(0);
  await expect(page.getByText("Редактирование результата пока не подключено.")).toBeVisible();
  expect(posts).toBe(0);
});

test("an unreadable history blocks fresh paid images until owner history is verified", async ({
  page
}) => {
  let historyAvailable = false;
  let posts = 0;
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({ json: capabilityResponse })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill(historyAvailable ? { json: { items: [] } } : { status: 503 })
  );
  await page.route("**/api/v1/media/images", (route) => {
    posts++;
    return route.fulfill({ status: 503 });
  });
  await page.goto("/?surface=images");
  await page.getByLabel("Описание изображения", { exact: true }).fill("Лунная станция");
  await expect(page.getByText(/Новый платный запуск заблокирован до подтверждения/)).toBeVisible();
  const generate = page.getByRole("button", { name: "Сгенерировать изображение" });
  await expect(generate).toBeDisabled();
  historyAvailable = true;
  await page.getByRole("button", { name: "Проверить историю без запуска" }).click();
  await expect(generate).toBeEnabled();
  expect(posts).toBe(0);
});

test("lost speech acknowledgement restores the owner MP3 job after a reload without a paid replay", async ({
  page
}) => {
  const speechId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const speechCapability = {
    capabilities: {
      image_generation: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" },
      speech: { ready: true, model: "tts-1", reason: null },
      transcription: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" }
    }
  };
  let accepted: Record<string, unknown> | null = null;
  let posts = 0;
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({ json: speechCapability })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill({ json: { items: accepted ? [accepted] : [] } })
  );
  await page.route(`**/api/v1/media/jobs/${speechId}`, (route) =>
    route.fulfill({ json: accepted })
  );
  await page.route("**/api/v1/media/speech", async (route) => {
    posts++;
    const body = route.request().postDataJSON();
    expect(body.text).toBe("Проверка озвучки");
    expect(body.explicit_paid_consent).toBe(true);
    expect(body.client_request_id).toMatch(/^[a-f0-9-]{36}$/);
    expect(route.request().headers()["idempotency-key"]).toBe(body.client_request_id);
    accepted = {
      id: speechId,
      kind: "speech",
      status: "running",
      created_at: new Date().toISOString(),
      error_code: null,
      client_request_id: body.client_request_id,
      asset: null
    };
    await route.abort("failed");
  });
  await page.goto("/?surface=sound");
  await page.getByLabel("Текст для озвучивания").fill("Проверка озвучки");
  await page.getByRole("checkbox", { name: /Разрешаю этот платный вызов/ }).check();
  await page.getByRole("button", { name: "Создать MP3 на сервере" }).click();
  await expect(page.getByText("Статус MP3: running")).toBeVisible();
  expect(posts).toBe(1);
  await page.reload();
  await expect(page.getByText("Статус MP3: running")).toBeVisible();
  expect(posts).toBe(1);
  accepted = {
    ...accepted,
    status: "done",
    asset: { mime: "audio/mpeg", extension: "mp3", bytes: 3 }
  };
  await page.reload();
  await expect(page.getByText("Статус MP3: done")).toBeVisible();
  await expect(page.getByRole("link", { name: "Скачать MP3" }).first()).toBeVisible();
  expect(posts).toBe(1);
});

test("Sound blocks paid speech on unreadable owner history until a read-only check succeeds", async ({
  page
}) => {
  let historyAvailable = false;
  let posts = 0;
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          image_generation: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" },
          speech: { ready: true, model: "tts-1", reason: null },
          transcription: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill(historyAvailable ? { json: { items: [] } } : { status: 503 })
  );
  await page.route("**/api/v1/media/speech", (route) => {
    posts++;
    return route.fulfill({ status: 503 });
  });
  await page.goto("/?surface=sound");
  await page.getByLabel("Текст для озвучивания").fill("Не отправлять");
  await page.getByRole("checkbox", { name: /Разрешаю этот платный вызов/ }).check();
  const generate = page.getByRole("button", { name: "Создать MP3 на сервере" });
  await expect(page.getByText(/История MP3 пока недоступна/)).toBeVisible();
  await expect(generate).toBeDisabled();
  historyAvailable = true;
  await page.getByRole("button", { name: "Проверить историю MP3 без запуска" }).click();
  await expect(generate).toBeEnabled();
  expect(posts).toBe(0);
});

test("Sound keeps its unsent text draft across Studio navigation and reload", async ({ page }) => {
  let paidPosts = 0;
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          image_generation: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" },
          speech: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" },
          transcription: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [] } }));
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/media/") && request.method() === "POST") paidPosts++;
  });
  await page.goto("/?surface=sound");
  await page.getByLabel("Текст для озвучивания").fill("Черновик локальной озвучки");
  await page.goto("/?surface=images");
  await page.goto("/?surface=sound");
  await expect(page.getByLabel("Текст для озвучивания")).toHaveValue("Черновик локальной озвучки");
  await page.reload();
  await expect(page.getByLabel("Текст для озвучивания")).toHaveValue("Черновик локальной озвучки");
  expect(paidPosts).toBe(0);
});

test("Sound distinguishes unavailable owned MP3 history from an empty history", async ({
  page
}) => {
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          image_generation: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" },
          speech: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" },
          transcription: { ready: false, model: null, reason: "PAID_EXECUTION_DISABLED" }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ status: 503 }));
  await page.goto("/?surface=sound");
  await expect(page.getByText(/Не удалось загрузить историю MP3/)).toBeVisible();
  await expect(page.getByText("Сохранённых записей пока нет.")).toHaveCount(0);
});

test("edits a saved PNG with a mask and compares both versions after reload", async ({ page }) => {
  const revisedId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const snapshot = {
    id: jobId,
    kind: "image",
    status: "done",
    error_code: null,
    created_at: "2026-11-26T13:00:00.000Z",
    asset: { mime: "image/png", extension: "png", bytes: 69 }
  };
  const mask =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
  let revised:
    | (typeof snapshot & { parameters: { source_job_id: string }; client_request_id: string })
    | undefined;
  const red = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64"
  );
  const blue = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC",
    "base64"
  );
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          ...capabilityResponse.capabilities,
          image_editing: { ready: true, model: "gpt-image-1", reason: null },
          image_region_editing: { ready: true, model: "gpt-image-1", reason: null }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill({ json: { items: revised ? [revised, snapshot] : [snapshot] } })
  );
  await page.route(`**/api/v1/media/jobs/${revisedId}`, (route) =>
    route.fulfill({ json: revised })
  );
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      ...(route.request().url().endsWith("?download=1")
        ? { headers: { "content-disposition": 'attachment; filename="version.png"' } }
        : {}),
      body: route.request().url().includes(revisedId) ? blue : red
    })
  );
  await page.route("**/api/v1/media/images", (route) => {
    const body = route.request().postDataJSON() as {
      source_job_id?: string;
      references?: unknown;
      mask_base64?: string;
      source_sha256?: string;
      explicit_paid_consent?: boolean;
      client_request_id: string;
    };
    expect(body.source_job_id).toBe(jobId);
    expect(body.mask_base64).toBe(mask);
    expect(body.source_sha256).toBe(createHash("sha256").update(red).digest("hex"));
    expect(body.explicit_paid_consent).toBe(true);
    expect(body.references).toBeUndefined();
    revised = {
      ...snapshot,
      id: revisedId,
      created_at: "2026-11-26T13:01:00.000Z",
      parameters: { source_job_id: jobId },
      client_request_id: body.client_request_id
    };
    return route.fulfill({ status: 202, json: revised });
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/?surface=images");
  const open = async (id: string) => {
    await page.locator(`button:has(img[src="/api/v1/media/assets/${id}"])`).click();
  };
  await open(jobId);
  await page.getByRole("button", { name: "Продолжить редактирование" }).click();
  const source = page.getByRole("img", { name: "Исходник для правки" });
  await expect(source).toBeVisible();
  await expect
    .poll(() => source.evaluate((image) => (image as HTMLImageElement).naturalWidth))
    .toBe(1);
  await page.getByLabel("PNG-маска").setInputFiles({
    name: "saved-mask.png",
    mimeType: "image/png",
    buffer: Buffer.from(mask, "base64")
  });
  await expect(page.getByRole("button", { name: "Убрать маску saved-mask.png" })).toBeVisible();
  await page.getByLabel("Описание изображения", { exact: true }).fill("Измени цвет");
  await page.getByRole("button", { name: "Изменить изображение", exact: true }).click();
  await expect(page.getByRole("img", { name: "Сгенерированное изображение" })).toHaveAttribute(
    "src",
    new RegExp(revisedId)
  );
  await page.reload();
  await open(revisedId);
  await page.getByRole("button", { name: "Сравнить с исходником" }).click();
  await expect(page.getByRole("img", { name: "Исходное изображение" })).toHaveAttribute(
    "src",
    new RegExp(jobId)
  );
  await page.getByRole("combobox", { name: "Сравнить с версией из истории" }).selectOption(jobId);
  await expect(
    page.getByRole("img", { name: "Изображение из истории для сравнения" })
  ).toHaveAttribute("src", new RegExp(jobId));
  expect(
    await page.getByRole("link", { name: "Скачать сравниваемую версию" }).getAttribute("href")
  ).toContain(jobId);
  const editedFile = page.waitForEvent("download");
  await page.getByRole("link", { name: "Скачать PNG" }).click();
  expect(await readFile(await (await editedFile).path())).toEqual(blue);
  await page.getByRole("button", { name: "Открыть исходную версию" }).click();
  await expect(page.getByRole("link", { name: "Скачать PNG" })).toHaveAttribute(
    "href",
    new RegExp(jobId)
  );
  const originalFile = page.waitForEvent("download");
  await page.getByRole("link", { name: "Скачать PNG" }).click();
  expect(await readFile(await (await originalFile).path())).toEqual(red);
});

test("sends Studio speech options and opens the returned audio format", async ({ page }) => {
  const existing = {
    client_request_id: "",
    id: jobId,
    kind: "speech",
    status: "done",
    error_code: null,
    created_at: "2026-11-26T13:00:00.000Z",
    asset: { mime: "audio/wav", extension: "wav", bytes: 44 }
  };
  let written = false;
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          ...capabilityResponse.capabilities,
          speech: {
            ready: true,
            model: "gpt-4o-mini-tts",
            reason: null,
            constraints: {
              voices: ["alloy", "nova"],
              formats: ["mp3", "wav"],
              minSpeed: 0.25,
              maxSpeed: 4
            }
          }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill({ json: { items: written ? [existing] : [] } })
  );
  await page.route("**/api/v1/media/speech", (route) => {
    const request = route.request().postDataJSON() as { client_request_id: string };
    expect(request).toMatchObject({
      text: "Проверочный текст",
      voice: "nova",
      speed: 1.5,
      format: "wav",
      explicit_paid_consent: true
    });
    existing.client_request_id = request.client_request_id;
    written = true;
    return route.fulfill({ status: 202, json: existing });
  });
  await page.goto("/?surface=sound");
  await page.getByLabel("Текст для озвучивания").fill("Проверочный текст");
  await page.getByLabel("Голос провайдера").selectOption("nova");
  await page.getByLabel("Формат записи").selectOption("wav");
  await page.getByLabel("Скорость озвучивания").fill("1.5");
  await page.getByLabel(/Разрешаю этот платный вызов/).check();
  await page.getByRole("button", { name: "Создать WAV на сервере" }).click();
  await expect(page.getByRole("link", { name: "Скачать WAV" }).first()).toHaveAttribute(
    "href",
    new RegExp(jobId)
  );
  await expect(page.locator("audio").first()).toHaveAttribute("src", new RegExp(jobId));
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "Статус WAV: done" })).toBeVisible();
});

test("Studio sends the original mask only with the matching PNG and explicit consent", async ({
  page
}) => {
  const b64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
  const png = Buffer.from(b64, "base64");
  const ready = { ready: true, model: "gpt-image-1", reason: null };
  let posts = 0;
  let job: Record<string, unknown> | null = null;
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          ...capabilityResponse.capabilities,
          image_editing: ready,
          image_region_editing: ready
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill({ json: { items: job ? [job] : [] } })
  );
  await page.route(`**/api/v1/media/jobs/${jobId}`, (route) => route.fulfill({ json: job }));
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({ contentType: "image/png", body: png })
  );
  await page.route("**/api/v1/media/images", (route) => {
    const body = route.request().postDataJSON() as {
      mask_base64: string;
      client_request_id: string;
    };
    expect(body).toMatchObject({
      mask_base64: b64,
      source_sha256: createHash("sha256").update(png).digest("hex"),
      explicit_paid_consent: true,
      references: [{ kind: "image", media_type: "image/png", data_base64: b64 }]
    });
    expect(route.request().headers()["x-kosmora-media-consent"]).toBe("explicit");
    posts++;
    job = {
      id: jobId,
      kind: "image",
      status: "done",
      error_code: null,
      created_at: "2026-11-29T00:00:00Z",
      client_request_id: body.client_request_id,
      asset: { mime: "image/png", extension: "png", bytes: png.length }
    };
    return route.fulfill({ status: 202, json: job });
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/?surface=images");
  const addMask = page.getByRole("button", { name: /Добавить маску/ });
  await expect(addMask).toBeDisabled();
  await page
    .getByLabel("Файлы референсов")
    .setInputFiles({ name: "source.png", mimeType: "image/png", buffer: png });
  await expect(addMask).toBeEnabled();
  await page
    .getByLabel("PNG-маска")
    .setInputFiles({ name: "mask.png", mimeType: "image/png", buffer: png });
  await expect(page.getByRole("button", { name: "Убрать маску mask.png" })).toBeVisible();
  expect(posts).toBe(0);
  await page.getByLabel("Описание изображения", { exact: true }).fill("Измени выбранную область");
  await page.getByRole("button", { name: "Изменить изображение", exact: true }).click();
  await expect(page.getByRole("img", { name: "Сгенерированное изображение" })).toHaveAttribute(
    "src",
    new RegExp(jobId)
  );
  expect(posts).toBe(1);
});

test("Sound restores a paid transcription after losing the response and downloads the saved text", async ({
  page
}) => {
  const { join } = await import("node:path");
  const audio = await readFile(join(__dirname, "../../api/test/fixtures/studio-effect.mp3"));
  const text = "Сохранённая расшифровка аудиофайла.";
  const id = "eddcba23-298d-4c09-9c2a-a58e6284ea3b";
  let posts = 0;
  let requestId = "";
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          transcription: { ready: true, model: "fixture", reason: null }
        }
      }
    })
  );
  await page.route("**/api/v1/media/jobs", (route) =>
    route.fulfill({
      json: {
        items: posts
          ? [
              {
                id,
                kind: "transcription",
                status: "done",
                error_code: null,
                asset: null,
                created_at: "2026-12-01T10:00:00Z",
                client_request_id: requestId,
                transcript: text
              }
            ]
          : []
      }
    })
  );
  await page.route("**/api/v1/media/transcriptions", async (route) => {
    requestId = route.request().headers()["idempotency-key"]!;
    expect(requestId).toMatch(/^[a-f0-9-]{36}$/u);
    expect(route.request().postDataJSON()).toEqual({
      audio_base64: audio.toString("base64"),
      mime: "audio/mpeg",
      explicit_paid_consent: true,
      client_request_id: requestId
    });
    posts++;
    await route.abort("failed");
  });
  await page.goto("/?surface=sound");
  const panel = page.getByRole("region", { name: "Расшифровка аудио" });
  await panel.getByLabel("Аудиофайл для расшифровки").setInputFiles({
    name: "recording.mp3",
    mimeType: "audio/mpeg",
    buffer: audio
  });
  await expect(panel.getByRole("button", { name: "Расшифровать аудио" })).toBeDisabled();
  await panel.getByLabel("Разрешаю платную расшифровку").check();
  await panel.getByRole("button", { name: "Расшифровать аудио" }).click();
  await expect(panel.getByLabel("Текст расшифровки")).toHaveValue(text);
  await page.reload();
  await expect(panel.getByLabel("Текст расшифровки")).toHaveValue(text);
  const started = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Скачать расшифровку TXT" }).click();
  expect(await readFile(await (await started).path(), "utf8")).toBe(text);
  expect(posts).toBe(1);
});
