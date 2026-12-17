import { expect, test } from "@playwright/test";

/** Product focus, December 4: no standalone audio entry; old saved-work links remain compatible. */
test("legacy Music link remains readable and honestly reports an unconnected provider", async ({
  page
}) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("kosmora:profile-onboarding.v1", "done");
      localStorage.removeItem("cosmora:workspace-surface");
    } catch {
      /* Storage may be unavailable. */
    }
  });
  await page.goto("/?surface=music");
  await expect(page.getByRole("heading", { name: "Music", exact: true, level: 2 })).toBeVisible();
  await expect(page.getByText("Генерация музыки не подключена")).toBeVisible();
  const generate = page.getByRole("button", { name: "Сгенерировать музыку" });
  await expect(generate).toBeDisabled();
  // No fake result and no paid media request.
  await expect(page.getByRole("button", { name: /Скачать/ })).toHaveCount(0);
  const paid: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/v1/media/"))
      paid.push(request.url());
  });
  expect(paid).toEqual([]);
});

test("desktop quick switcher and mobile tools omit standalone audio while chat voice remains available", async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.goto("/");
  await expect(page.getByLabel("Сообщение Kosmora", { exact: true })).toBeEnabled();
  await expect(
    page.getByRole("button", { name: "Открыть голосового помощника", exact: true })
  ).toBeVisible();
  await page.keyboard.press("Control+k");
  const quick = page.getByRole("dialog", { name: "Быстрый переход", exact: true });
  await expect(quick).toBeVisible();
  await expect(quick.getByRole("button", { name: /^(Sound|Music|Видео)/ })).toHaveCount(0);
  await quick.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("navigation", { name: "Мобильная навигация" })
    .getByRole("button", { name: "Все разделы", exact: true })
    .click();
  const mobile = page.getByRole("dialog", { name: "Ваше пространство", exact: true });
  await expect(mobile).toBeVisible();
  await expect(mobile.getByRole("button", { name: /^(Sound|Music|Видео)/ })).toHaveCount(0);
  for (const name of ["Изображения", "Сайты", "Games"])
    await expect(mobile.getByRole("button", { name, exact: true })).toBeVisible();
  await page.screenshot({ path: "../../qa/product-focus-mobile.png" });
});

test("the Studio overview catalog is no longer reachable", async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("kosmora:profile-onboarding.v1", "done");
      localStorage.removeItem("cosmora:workspace-surface");
    } catch {
      /* Storage may be unavailable. */
    }
  });
  await page.goto("/?surface=studio");
  await expect(page).toHaveURL(/surface=files/);
  await expect(page.getByRole("heading", { name: "Kosmora Studio", level: 2 })).toHaveCount(0);
  // Removed standalone audio entries; saved jobs and voice internals are retained.
  await expect(page.locator(".studio-section")).toHaveCount(0);
  const studio = page.locator(".studio-switcher");
  await expect(studio.getByRole("button", { name: "Music", exact: true })).toHaveCount(0);
  await expect(studio.getByRole("button", { name: "Sound", exact: true })).toHaveCount(0);
  await expect(studio.getByRole("button", { name: "Видео", exact: true })).toHaveCount(0);
  for (const name of ["Изображения", "Сайты", "Игры"])
    await expect(studio.getByRole("button", { name, exact: true })).toBeVisible();
});
