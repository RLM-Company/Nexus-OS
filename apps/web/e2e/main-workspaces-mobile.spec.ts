import { expect, test } from "@playwright/test";

const mobileWorkspaces = [
  { button: "Skills", heading: "Skills" },
  { button: "Интеграции", heading: "Интеграции" },
  { button: "Настройки", heading: "Настройки" },
  { button: "Koscode", heading: "Новый чат" },
  { button: "Koswork", heading: "Новый чат" },
  { button: "Изображения", heading: "Создание изображений" },
  { button: "Stars", heading: "Stars" }
] as const;

test("keeps every main workspace usable at 390x844", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const mobileNav = page.getByRole("navigation", { name: "Мобильная навигация" });
  await expect(mobileNav).toBeVisible();

  for (const workspace of mobileWorkspaces) {
    const isMode = ["Koscode"].includes(workspace.button);
    await mobileNav.getByRole("button", { name: "Все разделы", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "Ваше пространство" });
    await expect(menu.getByRole("button", { name: /^(Sound|Music|Видео)$/ })).toHaveCount(0);
    const destinations = isMode ? menu.locator(".drawer-modes") : menu;
    await destinations
      .getByRole("button", { name: new RegExp(`^${workspace.button}(?:\\s|$)`) })
      .click();
    await expect(menu).not.toBeVisible();
    const isChat = ["Koscode", "Koswork"].includes(workspace.button);
    await expect(page.locator(".topbar h1")).toHaveText(
      workspace.button === "Koscode" ? "Новая сессия" : isChat ? "Новый чат" : workspace.button
    );
    if (workspace.button === "Stars") {
      await expect(page.getByRole("dialog", { name: "Знакомство со Stars" })).toBeVisible();
      await page.getByRole("button", { name: "Пропустить", exact: true }).click();
      await expect(
        page
          .getByRole("heading", { name: "Stars", exact: true })
          .or(page.getByRole("region", { name: "Карта агентов" }))
          .first()
      ).toBeVisible();
    } else if (isChat) {
      await expect(
        page.getByLabel(
          workspace.button === "Koscode" ? "Сообщение Koscode" : "Сообщение Kosmora",
          {
            exact: true
          }
        )
      ).toBeEnabled();
      await expect(page.locator(".sidebar")).toHaveAttribute(
        "data-space",
        workspace.button === "Koscode" ? "coscode" : "kosmora"
      );
    } else {
      await expect(
        page
          .locator(".capability-workspace")
          .getByRole("heading", { name: workspace.heading, exact: true })
      ).toBeVisible();
    }

    const layout = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth
    }));
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.viewportWidth);
  }
});
