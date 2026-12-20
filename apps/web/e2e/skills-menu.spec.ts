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
    await expect(menu.getByRole("group", { name: "Навыки" }).getByRole("button")).toHaveCount(12);
    await expect(menu.getByRole("button", { name: /^Прикрепить/ })).toHaveCount(2);
    await expect(
      menu.getByRole("button", { name: "Прикрепить фото", exact: true })
    ).toBeInViewport();
    await page.evaluate(() => document.fonts.ready);
    await expect(menu.getByRole("button", { name: "Прикрепить файл" })).toBeInViewport();
    await page.screenshot({ path: info.outputPath("skills.png") });
    await expect(menu.getByRole("button", { name: "Создать изображение" })).toBeInViewport({
      ratio: 0.99
    });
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

for (const [skill, surface, region] of [
  ["Галерея", "gallery", "Галерея изображений"],
  ["Документы", "documents", "Documents 2.0 — шаблоны"],
  ["Таблицы", "tables", "Data Workbench"],
  ["Canvas", "canvas", "Редактор Canvas"],
  ["3D-модели", "forma", "3D-моделирование Forma"]
] as const) {
  test("Opens the real editor from the composer for " + skill, async ({ page, request }, info) => {
    const created = await request.post("/api/v1/projects/empty", {
      data: { title: "Тест " + skill, client_project_id: crypto.randomUUID() }
    });
    expect(created.status()).toBe(201);
    const id = (await created.json()).project.id;
    await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
    await page.goto("/?mode=kosmora");
    await page.getByRole("button", { name: "Добавить в чат" }).click();
    await page
      .getByRole("group", { name: "Навыки", exact: true })
      .getByRole("button", { name: skill, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp("[?&]surface=" + surface + "(?:&|$)"));
    if (surface !== "tables" && surface !== "gallery") {
      const project = page.getByRole("combobox", { name: "Проект", exact: true });
      await project.selectOption(id);
      await expect(project).toHaveValue(id);
    }
    await expect(page.getByRole("region", { name: region, exact: true })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: info.outputPath(surface + ".png") });
  });
}
