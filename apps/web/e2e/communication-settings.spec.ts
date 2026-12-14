import { expect, test } from "@playwright/test";

test("owner can change and reload communication preferences", async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("kosmora:profile-onboarding.v1", "done")
  );
  await page.goto("/personal-settings#model-settings");

  const settings = page.getByTestId("communication-settings");
  await expect(settings).toBeVisible();
  const adaptive = settings.getByRole("switch", {
    name: "Подстраивать манеру общения под мои сообщения"
  });
  await expect(adaptive).toBeChecked();
  await adaptive.uncheck();
  const saved = settings.getByRole("status").filter({ hasText: "Настройки общения сохранены." });
  await expect(saved).toBeVisible();

  const address = settings.getByRole("combobox", { name: "Форма обращения" });
  await address.click();
  await page.getByRole("option", { name: "На «вы»" }).click();
  const savedAfterAddress = settings
    .getByRole("status")
    .filter({ hasText: "Настройки общения сохранены." });
  await expect(savedAfterAddress).toBeVisible();

  await page.reload();
  const restored = page.getByTestId("communication-settings");
  await expect(restored.getByRole("switch", {
    name: "Подстраивать манеру общения под мои сообщения"
  })).not.toBeChecked();
  const restoredAddress = restored.getByRole("combobox", { name: "Форма обращения" });
  await expect(restoredAddress).toHaveText("На «вы»");
});
