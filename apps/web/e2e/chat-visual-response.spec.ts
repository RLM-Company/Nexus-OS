import { expect, test } from "@playwright/test";

test("renders visual replies in chat, recalculates locally and restores the saved answer", async ({
  page
}) => {
  await page.goto("/");
  await page.getByLabel("Сообщение Kosmora").fill("Покажи тестовые визуальные блоки");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page.locator(".live-badge").and(page.getByRole("status"))).toHaveText(
    /Ответ получен/
  );
  const reply = page.locator(".message.assistant");
  await expect(reply.getByRole("img", { name: "Тренд", exact: true })).toBeVisible();
  await reply.getByText("Данные графика", { exact: true }).click();
  await expect(reply.getByRole("table").first()).toContainText("10");
  const calculator = reply.getByRole("region", { name: "Расчёт" });
  await expect(calculator.locator("output")).toHaveText("10 ₽");
  const slider = calculator.getByRole("slider");
  await slider.focus();
  await slider.press("ArrowRight");
  await expect(calculator.locator("output")).toHaveText("15 ₽");
  await calculator.getByRole("button", { name: "Сбросить значения" }).click();
  await expect(calculator.locator("output")).toHaveText("10 ₽");
  const checklist = reply.getByRole("region", { name: "План" });
  await checklist.getByRole("checkbox", { name: "Первый этап" }).check();
  await expect(checklist).toContainText("1 из 2 отмечено");
  const safe = reply.getByRole("region", { name: "Безопасный текст" });
  await expect(safe).toContainText("<img src=x onerror=alert(1)>");
  await expect(safe.locator("img, script")).toHaveCount(0);
  await page.reload();
  await expect(
    page.locator(".message.assistant").getByRole("img", { name: "Тренд" })
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Расчёт" }).locator("output")).toHaveText("10 ₽");
});
