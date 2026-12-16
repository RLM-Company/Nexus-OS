import { expect, test } from "@playwright/test";
test("Aurora preview changes local appearance only", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.goto("/?surface=settings");
  await page.getByRole("button", { name: "Тарифы", exact: true }).click();
  const requests: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /billing|payments|checkout|subscription/.test(r.url()))
      requests.push(r.url());
  });
  const root = page.locator("html");
  await page.getByText("Купить Plus").click();
  await expect(root).toHaveAttribute("data-aurora", "white");
  await page.getByRole("button", { name: /Вега/ }).click();
  await page.getByText("Купить Pro").click();
  await expect(page.locator(".hero")).toBeVisible();
  await expect(page).toHaveURL(/mode=kosmora/);
  await page.goto("/?surface=settings");
  await page.reload();
  await expect(root).toHaveAttribute("data-aurora", "pro");
  await expect(root).toHaveAttribute("data-friend", "sky");
  await page.getByRole("button", { name: "Тарифы", exact: true }).click();
  await page.getByLabel("Уменьшить движение").check();
  await expect(root).toHaveAttribute("data-still", "true");
  await page.getByText("Вернуться на Базовый").click();
  await expect(root).toHaveAttribute("data-aurora", "white");
  expect(requests).toEqual([]);
});
