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
    const {
      project: { id }
    } = (await created.json()) as { project: { id: string } };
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

test("one photo picker and one document picker share the batch limit without disabling skills", async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.goto("/");
  const draft = page.getByLabel("Сообщение Kosmora");
  await draft.fill("Оставь черновик");
  const plus = page.getByRole("button", { name: "Добавить в чат" });
  const menu = page.getByRole("group", { name: "Файлы и навыки", exact: true });
  const photos = menu.getByRole("button", { name: "Прикрепить фото", exact: true });
  const documents = menu.getByRole("button", { name: "Прикрепить файл", exact: true });
  const list = page.getByRole("list", { name: "Прикреплённые файлы" });
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 16;
    canvas.getContext("2d")!.fillRect(0, 0, 16, 16);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  await plus.click();
  const [photo] = await Promise.all([page.waitForEvent("filechooser"), photos.click()]);
  expect(photo.isMultiple()).toBe(true);
  expect(await photo.element().getAttribute("accept")).toBe(".png,.jpg,.jpeg");
  await photo.setFiles(
    ["one.png", "two.PNG"].map((name) => ({
      name,
      mimeType: "image/png",
      buffer: Buffer.from(png, "base64")
    }))
  );
  await expect(list.getByRole("img")).toHaveCount(2);
  await plus.click();
  await expect(photos).toBeDisabled();
  await expect(documents).toBeEnabled();
  const [files] = await Promise.all([page.waitForEvent("filechooser"), documents.click()]);
  expect(files.isMultiple()).toBe(true);
  expect(await files.element().getAttribute("accept")).toContain(".md");
  expect(await files.element().getAttribute("accept")).not.toContain(".png");
  await files.setFiles(
    ["work.md", "draft.txt"].map((name) => ({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("текст")
    }))
  );
  await expect(list.getByRole("listitem")).toHaveCount(4);
  await plus.click();
  await expect(photos).toBeDisabled();
  await expect(documents).toBeDisabled();
  await expect(menu.getByRole("button", { name: "Анализ файлов" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await list.getByRole("button", { name: "Удалить one.png" }).click();
  await plus.click();
  await expect(photos).toBeEnabled();
  await expect(documents).toBeEnabled();
  await expect(draft).toHaveValue("Оставь черновик");
});
