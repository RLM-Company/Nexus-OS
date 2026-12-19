import { expect, test } from "@playwright/test";

test("owner can change and reload communication preferences", async ({ page }) => {
  let communication = {
    version: 0,
    adaptive: true,
    address: "auto",
    tone: "auto",
    emoji: "auto",
    structure: "auto"
  };
  let conflictOnce = true;
  const accountSettings = {
    version: 0,
    relay_enabled: false,
    response_language: "ru",
    optimize_for: "balanced",
    preferred_provider: null,
    preferred_model: null,
    chat_style: "standard",
    task_decomposition: false,
    max_total_tokens: null,
    display_name: "",
    user_gender: "neutral",
    assistant_gender: "neutral"
  };

  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.route("**/api/v1/personal-settings", (route) =>
    route.fulfill({ json: { settings: accountSettings, available_models: [] } })
  );
  await page.route("**/api/v1/identity/sessions", (route) =>
    route.fulfill({ json: { items: [] } })
  );
  await page.route("**/api/v1/personal-settings/communication", async (route) => {
    if (route.request().method() === "PUT") {
      const body = route.request().postDataJSON() as {
        expected_version: number;
        adaptive: boolean;
        address: "auto" | "informal" | "formal";
        tone: string;
        emoji: string;
        structure: string;
      };
      if (conflictOnce) {
        conflictOnce = false;
        communication = { ...communication, version: 1, address: "informal" };
        await route.fulfill({
          status: 409,
          json: { error: { code: "COMMUNICATION_VERSION_CHANGED" } }
        });
        return;
      }
      if (body.expected_version !== communication.version) {
        await route.fulfill({
          status: 409,
          json: { error: { code: "COMMUNICATION_VERSION_CHANGED" } }
        });
        return;
      }
      communication = {
        version: communication.version + 1,
        adaptive: body.adaptive,
        address: body.address,
        tone: body.tone,
        emoji: body.emoji,
        structure: body.structure
      };
    }
    await route.fulfill({ json: { communication } });
  });

  await page.goto("/personal-settings#model-settings");
  const settings = page.getByTestId("communication-settings");
  await expect(settings).toBeVisible();
  const adaptive = settings.getByRole("switch", {
    name: "Подстраивать манеру общения под мои сообщения"
  });
  await expect(adaptive).toBeChecked();
  await adaptive.click();
  const saved = settings.getByRole("status").filter({ hasText: "Настройки общения сохранены." });
  await expect(saved).toBeVisible();
  await expect(adaptive).not.toBeChecked();

  const address = settings.getByRole("combobox", { name: "Форма обращения" });
  await expect(address).toHaveText("На «ты»");
  await address.click();
  await page.getByRole("option", { name: "На «вы»" }).click();
  const savedAfterAddress = settings
    .getByRole("status")
    .filter({ hasText: "Настройки общения сохранены." });
  await expect(savedAfterAddress).toBeVisible();

  await page.reload();
  const restored = page.getByTestId("communication-settings");
  await expect(
    restored.getByRole("switch", {
      name: "Подстраивать манеру общения под мои сообщения"
    })
  ).not.toBeChecked();
  const restoredAddress = restored.getByRole("combobox", { name: "Форма обращения" });
  await expect(restoredAddress).toHaveText("На «вы»");
  expect(communication).toMatchObject({ adaptive: false, address: "formal", version: 3 });
});
