import { expect, test } from "@playwright/test";

test("Orbit keeps real chat controls, reversible model menu and keyboard focus", async ({
  page
}) => {
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-design", "orbit");
  await expect(page.locator("#task")).toBeEnabled();
  const picker = page.locator("[data-model-picker]");
  const summary = picker.locator("summary");
  await summary.click();
  await expect(picker).toHaveJSProperty("open", true);
  await summary.click();
  // Reverse before the 170 ms exit settles, without an action lock.
  await summary.click();
  await expect(picker).toHaveAttribute("data-orbit-expanded", "true");
  await expect(picker.locator("[inert]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(picker).toHaveJSProperty("open", false);
  await expect(summary).toBeFocused();
  await page.getByRole("button", { name: "Работа", exact: true }).click();
  await expect(page.getByRole("button", { name: "Работа", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true"
  );
  const indicator = page.locator(".orbit-mode-indicator");
  await expect(indicator).toBeVisible();
  await expect
    .poll(async () => {
      const active = await page.getByRole("button", { name: "Работа", exact: true }).boundingBox();
      const background = await indicator.boundingBox();
      return Math.abs(active!.x - background!.x);
    })
    .toBeLessThan(1);
});

test("Orbit respects reduced motion and returns a real fixture response", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const input = page.locator("#task");
  await expect(input).toBeEnabled();
  await input.fill("B5 обычный ответ");
  await input.press("Enter");
  await expect(page.locator(".message.assistant").last()).toContainText("Обычный ответ B5.");
  const assistant = page.locator(".message.assistant").last();
  await expect(assistant.locator(".message-avatar")).toHaveCount(0);
  await expect(assistant.locator(".response-actions")).toBeVisible();
  expect(
    await page.locator(".sidebar").evaluate((el) => getComputedStyle(el).transitionDuration)
  ).toMatch(/^0s(?:, 0s)*$/);
});

test("Orbit mobile keeps composer and navigation inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("#task")).toBeEnabled();
  await expect(page.getByRole("navigation", { name: "Мобильная навигация" })).toBeVisible();
  const bounds = await page.locator(".composer").boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
