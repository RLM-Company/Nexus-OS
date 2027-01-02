import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installOfflineImageCapabilities } from "./fixtures/media-capabilities";

const png = readFileSync(join(process.cwd(), "e2e/fixtures/presentation-studio.png"));
const images = Array.from({ length: 26 }, (_, index) => ({
  id: `${(index + 1).toString(16).padStart(8, "0")}-0000-4000-8000-000000000001`,
  kind: "image",
  status: "done",
  error_code: null,
  created_at: new Date(Date.UTC(2026, 11, 6, 9, index)).toISOString(),
  asset: { mime: "image/png", extension: "png", bytes: png.length, width: 1280, height: 720 }
}));

async function openGallery(page: Page) {
  await page.goto("/?surface=images");
  await page.getByRole("button", { name: "Галерея", exact: true }).click();
  return page.getByRole("region", { name: "Галерея изображений", exact: true });
}
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await installOfflineImageCapabilities(page);
  await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [] } }));
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({
      contentType: "image/png",
      body: png,
      headers: route.request().url().includes("download=1")
        ? { "Content-Disposition": 'attachment; filename="kosmora-gallery.png"' }
        : {}
    })
  );
});

test("gallery pages saved images, filters, sorts, previews with keyboard focus and downloads without generation", async ({
  page
}) => {
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/media/") && request.method() !== "GET")
      mutations.push(request.url());
  });
  await page.route("**/api/v1/media/gallery", (route) =>
    route.fulfill({ json: { items: images } })
  );
  const gallery = await openGallery(page);
  await expect(gallery.getByText("Показано 24 из 26", { exact: true })).toBeVisible();
  await expect(gallery.getByRole("listitem")).toHaveCount(24);
  const cards = gallery.getByRole("button", { name: /^Открыть изображение/ });
  await expect(cards.first()).toHaveAccessibleName("Открыть изображение 0000001a");
  await gallery.getByRole("button", { name: "Показать ещё", exact: true }).click();
  await expect(gallery.getByRole("listitem")).toHaveCount(26);
  await gallery.getByLabel("Формат в галерее").selectOption("webp");
  await expect(gallery.getByText("Нет изображений выбранного формата.")).toBeVisible();
  await gallery.getByLabel("Формат в галерее").selectOption("all");
  await gallery.getByLabel("Порядок в галерее").selectOption("oldest");
  await expect(cards.first()).toHaveAccessibleName("Открыть изображение 00000001");
  await cards.first().click();
  const viewer = page.getByRole("dialog", { name: "Изображение 00000001", exact: true });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("button", { name: "Предыдущее изображение" })).toBeDisabled();
  await viewer.press("ArrowRight");
  await expect(viewer).toHaveCount(0);
  const second = page.getByRole("dialog", { name: "Изображение 00000002", exact: true });
  await expect(second).toBeVisible();
  const download = page.waitForEvent("download");
  await second.getByRole("link", { name: "Скачать PNG", exact: true }).click();
  expect((await download).suggestedFilename()).toBe("kosmora-gallery.png");
  await second.press("Escape");
  await expect(second).toHaveCount(0);
  await expect(cards.first()).toBeFocused();
  expect(mutations).toEqual([]);
});

test("loading, unreadable history and empty state stay distinct; a failed refresh hides stale results", async ({
  page
}) => {
  let state: "broken" | "empty" | "ready" | "unavailable" = "broken";
  await page.route("**/api/v1/media/gallery", (route) =>
    route.fulfill({
      status: state === "unavailable" ? 503 : 200,
      json:
        state === "broken"
          ? { items: [null] }
          : { items: state === "ready" ? images.slice(0, 1) : [] }
    })
  );
  const gallery = await openGallery(page);
  await expect(gallery.getByRole("alert")).toContainText("Не удалось загрузить галерею");
  await expect(gallery.getByText("Первое изображение — впереди")).toHaveCount(0);
  state = "ready";
  await gallery.getByRole("button", { name: "Повторить загрузку", exact: true }).click();
  await expect(gallery.getByRole("listitem")).toHaveCount(1);
  state = "unavailable";
  await gallery.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(gallery.getByRole("alert")).toBeVisible();
  await expect(gallery.getByRole("listitem")).toHaveCount(0);
  state = "empty";
  await gallery.getByRole("button", { name: "Повторить загрузку", exact: true }).click();
  await expect(gallery.getByText("Первое изображение — впереди")).toBeVisible();
  await gallery.getByRole("button", { name: "Создать изображение", exact: true }).click();
  await expect(page.getByLabel("Описание изображения", { exact: true })).toBeVisible();
});

test("a failed preview is explicit and can recover after a read-only refresh", async ({ page }) => {
  await page.route("**/api/v1/media/gallery", (route) =>
    route.fulfill({ json: { items: images.slice(0, 1) } })
  );
  await page.route("**/api/v1/media/assets/**", (route) => route.fulfill({ status: 404 }));
  const gallery = await openGallery(page);
  await expect(gallery.getByText("Превью недоступно", { exact: true })).toBeVisible();
  // Selecting the broken item must not offer a dead download or a broken reference.
  await gallery
    .getByRole("button", { name: /Открыть изображение/ })
    .first()
    .click();
  const viewer = gallery.getByRole("dialog");
  await expect(viewer.getByText("Файл результата отсутствует")).toBeVisible();
  await expect(viewer.locator("a[aria-disabled='true']")).toContainText("Скачать");
  await viewer.getByRole("button", { name: "Закрыть просмотр изображения" }).click();
  await page.unroute("**/api/v1/media/assets/**");
  await page.route("**/api/v1/media/assets/**", (route) =>
    route.fulfill({ body: png, contentType: "image/png" })
  );
  await gallery.getByRole("button", { name: "Обновить", exact: true }).click();
  await expect(gallery.getByRole("img")).toHaveCount(0); // card thumbnails are decorative
  await expect(gallery.locator("img")).toHaveCount(1);
  await expect(gallery.getByText("Превью недоступно", { exact: true })).toHaveCount(0);
});

test("gallery actions wait for a successful preview load", async ({ page }) => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/media/gallery", (route) =>
    route.fulfill({ json: { items: images.slice(0, 1) } })
  );
  await page.route("**/api/v1/media/assets/**", async (route) => {
    await ready;
    await route.fulfill({ body: png, contentType: "image/png" });
  });
  try {
    const gallery = await openGallery(page);
    await gallery.getByRole("button", { name: "Открыть изображение 00000001" }).click();
    const viewer = gallery.getByRole("dialog");
    await expect(viewer.locator("a[aria-disabled='true']")).toContainText("Скачать");
    release();
    await expect(viewer.getByRole("link", { name: "Скачать PNG", exact: true })).toHaveAttribute(
      "aria-disabled",
      "false"
    );
  } finally {
    release();
  }
});

test("using a saved image as a reference preserves the draft and does not dispatch editing", async ({
  page
}) => {
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/media/")) posts++;
  });
  await page.route("**/api/v1/media/capabilities", (route) =>
    route.fulfill({
      json: {
        capabilities: {
          image_generation: { ready: false },
          image_editing: { ready: true },
          speech: { ready: false },
          transcription: { ready: false }
        }
      }
    })
  );
  await page.route("**/api/v1/media/gallery", (route) =>
    route.fulfill({ json: { items: images.slice(0, 1) } })
  );
  await page.goto("/?surface=images");
  await page
    .getByLabel("Описание изображения", { exact: true })
    .fill("Сохранённый черновик правки");
  await page.getByRole("button", { name: "Галерея", exact: true }).click();
  await page.getByRole("button", { name: "Открыть изображение 00000001", exact: true }).click();
  await page.getByRole("button", { name: "Использовать как референс", exact: true }).click();
  await expect(page.getByLabel("Описание изображения", { exact: true })).toHaveValue(
    "Сохранённый черновик правки"
  );
  await expect(page.getByRole("img", { name: "Исходник для правки", exact: true })).toBeVisible();
  expect(posts).toBe(0);
});

test("Orbit gallery and viewer fit desktop and mobile with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/v1/media/gallery", (route) =>
    route.fulfill({ json: { items: images.slice(0, 5) } })
  );
  const gallery = await openGallery(page);
  await expect(gallery.getByRole("listitem")).toHaveCount(5);
  await page.evaluate(() => document.fonts.ready);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 950 });
    await page.screenshot({ path: `../../qa/gallery-${width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await gallery
      .getByRole("button", { name: /^Открыть изображение/ })
      .first()
      .click();
    const viewer = page.getByRole("dialog", { name: /^Изображение/ });
    const image = viewer.locator("img");
    await expect(image).toBeVisible();
    await image.evaluate((element: HTMLImageElement) => element.decode());
    const box = await viewer.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    expect(await viewer.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true
    );
    expect(await viewer.evaluate((element) => getComputedStyle(element).animationName)).toBe(
      "none"
    );
    await page.screenshot({ path: `../../qa/gallery-viewer-${width}.png` });
    await viewer.press("Escape");
  }
});

for (const width of [1440, 390])
  test("gallery labels, favorites and confirmed removal at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 });
    const first = images[0]!;
    let removed = 0;
    let edits = 0;
    await page.route("**/api/v1/media/gallery", (route) =>
      route.fulfill({ json: { items: [{ ...first, source_chat_id: "chat-test" }, images[1]] } })
    );
    await page.route("**/api/v1/media/gallery/" + first.id, (route) => {
      expect(route.request().method()).toBe("PUT");
      expect(route.request().postDataJSON()).toEqual({
        title: "Лунный маяк",
        favorite: true,
        expected_version: 0
      });
      edits++;
      return route.fulfill({
        json: { gallery_title: "Лунный маяк", gallery_favorite: true, gallery_version: 1 }
      });
    });
    await page.route("**/api/v1/media/assets/" + first.id, (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      removed++;
      return route.fulfill({ json: { deleted: true } });
    });
    const gallery = await openGallery(page);
    await gallery.getByRole("button", { name: "Открыть изображение 00000001" }).click();
    const viewer = page.getByRole("dialog");
    await expect(viewer.getByRole("link", { name: "Открыть исходный чат" })).toHaveAttribute(
      "href",
      "/?chat=chat-test"
    );
    await viewer.getByLabel("Название изображения").fill("Лунный маяк");
    await viewer.getByLabel("В избранном").check();
    await viewer.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(viewer.getByText("Сохранено", { exact: true })).toBeVisible();
    await viewer.press("Escape");
    await gallery.getByRole("button", { name: /★ Избранное/ }).click();
    await expect(gallery.getByRole("listitem")).toHaveCount(1);
    const search = gallery.getByLabel("Поиск в галерее");
    await search.fill("океан");
    await expect(gallery.getByRole("listitem")).toHaveCount(0);
    await search.fill("МАЯК");
    const card = gallery.getByRole("button", { name: "Открыть лунный маяк" });
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("gallery-" + width + ".png") });
    await card.click();
    await viewer.getByRole("button", { name: "Удалить изображение" }).click();
    await viewer.getByRole("button", { name: "Отмена", exact: true }).click();
    expect(removed).toBe(0);
    await viewer.getByRole("button", { name: "Удалить изображение" }).click();
    await viewer.getByRole("button", { name: "Удалить навсегда" }).click();
    await expect(viewer).toHaveCount(0);
    await expect(card).toHaveCount(0);
    expect([edits, removed]).toEqual([1, 1]);
  });
