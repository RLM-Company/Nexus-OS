import { test, expect } from "@playwright/test";
for (const width of [1440, 390]) {
  test("Skills and files in composer at " + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width > 400 ? 900 : 780 });
    await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
    await page.goto("/");
    await expect(page.locator(".studio-section")).toHaveCount(0);
    const plus = page.getByRole("button", { name: "Добавить в чат" });
    await plus.click();
    const menu = page.locator(".attachment-actions");
    await expect(menu.getByRole("group", { name: "Навыки" }).getByRole("button")).toHaveCount(9);
    await expect(
      menu.getByRole("group", { name: "Навыки" }).getByRole("button", { name: "Прикрепить файлы" })
    ).toBeInViewport();
    await expect(
      menu
        .getByRole("group", { name: "Навыки" })
        .getByRole("button", { name: "Прикрепить изображения" })
    ).toBeInViewport();
    await expect(menu.getByRole("button", { name: "Прикрепить файл" })).toBeInViewport();
    await page.screenshot({ path: info.outputPath("skills.png") });
    const last = menu.getByRole("button", { name: "Создать видео" });
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await last.click({ trial: true, timeout: 3000 });
    await page.keyboard.press("Escape");
    await expect(plus).toBeFocused();
    await plus.click();
    await menu.getByRole("button", { name: "Презентации" }).click();
    await expect(page).toHaveURL(/surface=presentations/);
    if (width === 390) {
      await page
        .locator(".mobile-nav")
        .getByRole("button", { name: "Навыки", exact: true })
        .click();
      await page.locator(".drawer-studio").getByRole("button", { name: "Сайты" }).click();
      await expect(page).toHaveURL(/surface=sites/);
    }
  });
}
