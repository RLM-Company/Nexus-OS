import { expect, test } from "@playwright/test";

test("image-first workspace saves source, passport and plan without implicit paid generation", async ({
  page
}) => {
  await page.goto("/presentations");
  await page.getByRole("textbox", { name: "Название", exact: true }).fill("Image-first acceptance");
  await page.getByRole("button", { name: "+ Создать", exact: true }).click();
  const workspace = page.getByRole("main");
  await expect(workspace.getByRole("region", { name: "Редактор презентации" })).toBeVisible();
  const openPanel = async (label: string) => {
    const summary = workspace.locator("summary:visible").filter({ hasText: label });
    await expect(summary).toHaveCount(1);
    await summary.click();
  };
  await openPanel("Исходный текст · Presentations 2.0");
  await workspace.getByLabel("Подготовка содержания").selectOption("provided");
  await workspace.getByLabel("Исходный текст", { exact: true }).fill("Original material");
  await workspace.getByRole("button", { name: "Сохранить исходный текст" }).click();
  await expect(
    workspace.getByText("Исходный материал сохранён. Генерация не запускалась.")
  ).toBeVisible();
  await openPanel("Art Director · Визуальный паспорт");
  await workspace.getByRole("button", { name: "Сохранить визуальный паспорт" }).click();
  await expect(
    workspace.getByText("Визуальный паспорт сохранён. Генерация не запускалась.")
  ).toBeVisible();
  await openPanel("Presentations 2.0 · План, генерация и экспорт");
  await expect(workspace.getByLabel("Текст на слайде")).toHaveValue("Original material");
  await workspace.getByRole("button", { name: "Сохранить план", exact: true }).click();
  await expect(workspace.getByText("План сохранён.", { exact: true })).toBeVisible();
  await expect(
    workspace.getByRole("button", { name: "Сгенерировать вариант", exact: true })
  ).toBeDisabled();
  await expect(
    workspace.getByRole("button", { name: "Скачать презентацию PPTX", exact: true })
  ).toBeDisabled();
});
