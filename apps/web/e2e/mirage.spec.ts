import { expect, test } from "@playwright/test";

for (const width of [1440, 390])
  test("Mirage reports its disabled route at " + width, async ({ page }, info) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width, height: 844 });
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PUT" && r.url().endsWith("/personal-settings/execution"))
        writes.push(r.url());
    });
    await page.goto("/");
    const picker = page.getByLabel("Выбор модели", { exact: true });
    await expect(picker).toHaveAttribute("aria-disabled", "false");
    await picker.click();
    const menu = page.getByRole("group", { name: "Параметры модели" });
    await menu.locator("button[aria-expanded]").click();
    await expect(menu.getByRole("button", { name: /Kosmora Mirage/ })).toBeDisabled();
    await expect(menu.getByText("Модель не подключена")).toBeVisible();
    await expect(menu.getByRole("button", { name: /Kosmora Jupiter/ })).toBeEnabled();
    await menu.screenshot({ path: info.outputPath("mirage.png"), animations: "disabled" });
    expect(writes).toEqual([]);
  });
