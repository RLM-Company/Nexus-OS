import { expect, test } from "@playwright/test";
import { installOfflineImageCapabilities } from "./fixtures/media-capabilities";

const installNavigationFixture = async (page: import("@playwright/test").Page) => {
  const items = Array.from({ length: 9 }, (_, index) => ({
    id: `search-chat-${index}`,
    title: index === 8 ? "Особый девятый чат" : `Разговор ${index + 1}`,
    created_at: "2026-09-27T12:00:00.000Z",
    updated_at: "2026-09-27T12:00:00.000Z",
    last_message_preview: null
  }));
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() === "GET")
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ items })
      });
    else await route.continue();
  });
};

test("search opens collapsed desktop history and can be cleared", async ({ page }) => {
  await installNavigationFixture(page);
  await page.goto("/");
  const sidebar = page.locator(".sidebar");
  await expect(sidebar.getByRole("button", { name: /Особый девятый чат/ })).toBeVisible();
  await sidebar.getByRole("button", { name: /Чаты 9/ }).click();
  await expect(sidebar.getByRole("button", { name: /Особый девятый чат/ })).toBeHidden();
  await sidebar.getByRole("button", { name: "Найти чат или проект" }).click();
  const search = sidebar.getByRole("textbox", { name: "Поиск чатов и проектов" });
  await search.fill("  ОСОБЫЙ  ");
  await expect(sidebar.getByRole("button", { name: /Особый девятый чат/ })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: /Разговор 1/ })).toBeHidden();
  await sidebar.getByRole("button", { name: "Очистить поиск" }).click();
  await expect(search).toBeFocused();
  await expect(sidebar.getByRole("button", { name: /Разговор 1/ })).toBeVisible();
});

test("mobile search reaches chats beyond the recent six", async ({ page }) => {
  await installNavigationFixture(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Все разделы" }).click();
  const drawer = page.getByRole("dialog", { name: "Ваше пространство" });
  await expect(drawer.getByRole("button", { name: "Особый девятый чат" })).toHaveCount(0);
  const search = drawer.getByRole("searchbox", { name: "Поиск чатов и проектов" });
  await search.fill("особый");
  await expect(drawer.getByRole("button", { name: "Особый девятый чат" })).toBeVisible();
  await search.press("Escape");
  await expect(drawer).toBeVisible();
  await expect(search).toHaveValue("");
  await search.press("Escape");
  await expect(drawer).toBeHidden();
});

test("an old Studio overview link opens a real tool instead of the removed catalog", async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem("cosmora:workspace-surface", "code"));
  await page.goto("/?surface=studio");
  // The Studio overview page was removed in stage three; legacy links land on
  // the first working tool rather than a card catalog.
  await expect(page).toHaveURL(/surface=files/);
  await expect(page.locator(".studio-section")).not.toContainText("Обзор Studio");
  await expect(page.getByRole("heading", { name: "Kosmora Studio", level: 2 })).toHaveCount(0);
});

test("shows a searchable plan with real entry points and honest future requirements", async ({
  page
}) => {
  await page.goto("/?surface=features");
  await expect(
    page.locator(".capability-workspace").getByRole("heading", { name: "Возможности", exact: true })
  ).toBeVisible();
  const catalog = page.locator(".fc");
  await catalog.getByRole("button", { name: "Скоро", exact: true }).click();
  await expect(catalog.getByText(/^\d+ в планах$/)).toBeVisible();
  await catalog.getByText("Коллективный Work").click();
  await expect(catalog.getByText(/Главный владелец управляет ролями/)).toBeVisible();
  await catalog.getByRole("textbox", { name: "Поиск возможностей" }).fill("автономность");
  await expect(catalog.getByText("Custom автономность")).toBeVisible();
  await catalog.getByRole("button", { name: "Все", exact: true }).click();
  await catalog.getByRole("textbox", { name: "Поиск возможностей" }).fill("PDF");
  await catalog.getByRole("button", { name: "Открыть · Документы" }).click();
  await expect(page).toHaveURL(/surface=files/);
  await expect(page.getByRole("heading", { name: "Kosmora Studio", level: 2 })).toHaveCount(0);
});

test("opens Games from the Studio sidebar and keeps a shareable surface URL", async ({ page }) => {
  await page.goto("/?surface=work");
  await page
    .locator(".sidebar-tools")
    .getByRole("button", { name: /Kosmora Studio/ })
    .click();
  await page.locator(".studio-section").getByRole("button", { name: "Games", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Games", level: 1 })).toBeVisible();
  await expect(page).toHaveURL(/surface=games/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Games", level: 1 })).toBeVisible();
});

test("restores separate media settings without automatic generation", async ({ page }) => {
  await installOfflineImageCapabilities(page);
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && !request.url().endsWith("/chat-navigation/import-pins"))
      writes.push(request.url());
  });
  await page.goto("/?surface=images");
  await page.getByLabel("Описание изображения", { exact: true }).fill("Станция у моря");
  await page.getByRole("button", { name: "3:2 · 1536 × 1024" }).click();
  await page.getByLabel("Качество изображения").selectOption("high");
  await page.getByLabel("Формат результата").selectOption("webp");
  await page.getByRole("combobox", { name: "Стиль", exact: true }).selectOption("Кино");
  await page.goto("/?surface=video");
  await page.getByLabel("Описание сцены", { exact: true }).fill("Волны и движение камеры");
  await page.getByRole("combobox", { name: "Длительность", exact: true }).selectOption("10");
  await page.goto("/?surface=images");
  await expect(page.getByLabel("Описание изображения", { exact: true })).toHaveValue(
    "Станция у моря"
  );
  await expect(page.getByRole("button", { name: "3:2 · 1536 × 1024" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(page.getByLabel("Качество изображения")).toHaveValue("high");
  await expect(page.getByLabel("Формат результата")).toHaveValue("webp");
  await expect(page.getByRole("combobox", { name: "Стиль", exact: true })).toHaveValue("Кино");
  await page.goto("/?surface=video");
  await expect(page.getByLabel("Описание сцены", { exact: true })).toHaveValue(
    "Волны и движение камеры"
  );
  await expect(page.getByRole("combobox", { name: "Длительность", exact: true })).toHaveValue("10");
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Длительность", exact: true })).toHaveValue("10");
  expect(writes).toEqual([]);
});

test("Koscode keeps a development brief as an unsent draft across mode changes", async ({
  page
}) => {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && !request.url().endsWith("/chat-navigation/import-pins"))
      writes.push(request.url());
  });
  await page.goto("/");
  const modeTrigger = page.getByLabel("Режимы Kosmora", { exact: true });
  const modeMenu = page.locator(".workspace-mode-menu");
  await modeTrigger.click();
  await modeMenu.getByRole("button", { name: "Koscode", exact: true }).click();
  const composer = page.getByLabel("Сообщение Koscode", { exact: true });
  await composer.fill(
    "Добавить поиск по названиям проектов\nКритерии готовности: поиск не зависит от регистра"
  );
  await modeTrigger.click();
  await modeMenu.getByRole("button", { name: "Kosmora", exact: true }).click();
  await modeTrigger.click();
  await modeMenu.getByRole("button", { name: "Koscode", exact: true }).click();
  await expect(page.locator('.sidebar[data-space="coscode"]')).toBeVisible();
  await expect(composer).toHaveValue(/Добавить поиск по названиям проектов/);
  await expect(composer).toHaveValue(/поиск не зависит от регистра/);
  expect(writes).toEqual([]);
});

test("opens and dismisses the owner menu and persists UI preferences", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByLabel("Аккаунт владельца", { exact: true });
  await trigger.click();
  await expect(page.getByRole("button", { name: "Настройки", exact: true })).toBeVisible();
  // Escape must restore the trigger even when focus is inside the animated panel.
  await page.getByRole("button", { name: "Настройки", exact: true }).focus();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Настройки", exact: true })).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.locator(".topbar h1").click();
  await expect(page.getByRole("button", { name: "Настройки", exact: true })).toBeHidden();
  await trigger.click();
  await page.getByRole("button", { name: "Настройки", exact: true }).click();
  await page.getByRole("switch", { name: /Компактная навигация/ }).click();
  await expect(page.getByRole("switch", { name: /Компактная навигация/ })).toBeChecked();
  await page.getByRole("switch", { name: /Увеличенный текст/ }).click();
  await expect(page.getByRole("switch", { name: /Увеличенный текст/ })).toBeChecked();
  await expect(page.locator(".app-shell")).toHaveClass(/compact-navigation/);
  await expect(page.locator(".app-shell")).toHaveClass(/large-text/);
  await page.reload();
  await expect(page.getByRole("switch", { name: /Компактная навигация/ })).toBeChecked();
  await expect(page.getByRole("switch", { name: /Увеличенный текст/ })).toBeChecked();
});

test("recovers from invalid Studio drafts and UI preferences", async ({ page }) => {
  await installOfflineImageCapabilities(page);
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "kosmora:studio-settings:images",
      JSON.stringify({ prompt: 123, ratio: "invalid", style: "invalid" })
    );
    localStorage.setItem(
      "cosmora:ui-preferences",
      JSON.stringify({ compact: "true", largeText: [] })
    );
    localStorage.setItem("cosmora:workspace-surface", "images");
  });
  await page.goto("/");
  await expect(page.getByLabel("Описание изображения", { exact: true })).toHaveValue("");
  await expect(page.getByRole("button", { name: "1:1 · 1024 × 1024" })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  await expect(page.getByRole("combobox", { name: "Стиль", exact: true })).toHaveValue("Авто");
  await expect(page.locator(".app-shell")).not.toHaveClass(/compact-navigation|large-text/);
});
