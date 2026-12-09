import { expect, test } from "@playwright/test";

test("image-first workspace saves source, passport and plan without implicit paid generation", async ({
  page
}) => {
  await page.goto("/presentations");
  await page.getByRole("textbox", { name: "Название", exact: true }).fill("Image-first acceptance");
  await page.getByRole("button", { name: "+ Создать", exact: true }).click();
  await page.getByText("Исходный текст · Presentations 2.0", { exact: true }).click();
  await page.getByLabel("Подготовка содержания").selectOption("provided");
  await page.getByLabel("Исходный текст", { exact: true }).fill("Original material");
  await page.getByRole("button", { name: "Сохранить исходный текст" }).click();
  await expect(
    page.getByText("Исходный материал сохранён. Генерация не запускалась.")
  ).toBeVisible();
  await page.getByText("Art Director · Визуальный паспорт", { exact: true }).click();
  await page.getByRole("button", { name: "Сохранить визуальный паспорт" }).click();
  await expect(
    page.getByText("Визуальный паспорт сохранён. Генерация не запускалась.")
  ).toBeVisible();
  await page.getByText("Presentations 2.0 · План, генерация и экспорт", { exact: true }).click();
  await expect(page.getByLabel("Текст на слайде")).toHaveValue("Original material");
  await page.getByRole("button", { name: "Сохранить план", exact: true }).click();
  await expect(page.getByText("План сохранён.", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Сгенерировать вариант", exact: true })
  ).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Скачать презентацию PPTX", exact: true })
  ).toBeDisabled();
});
