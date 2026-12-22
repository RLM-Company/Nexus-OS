import { test, expect } from "@playwright/test";

for (const [surface, field] of [
  ["sound", "Текст для озвучивания"],
  ["music", "Описание музыки"],
  ["files", "Крупный документ"]
] as const) {
  test(`${surface} waits for the workspace before enabling draft input`, async ({ page }) => {
    // The owner-scoped key can change during shell hydration. The first visible
    // form must already belong to the settled workspace, including on deep links.
    const gate = Promise.withResolvers<void>();
    await page.route("**/api/v1/model-runtime", async (route) => {
      await gate.promise;
      await route.continue();
    });
    const available = {
      ready: true,
      provider: "fixture",
      model: "fixture",
      reason: null,
      constraints: { minSeconds: 1, maxSeconds: 60 }
    };
    await page.route("**/api/v1/media/capabilities", (route) =>
      route.fulfill({
        json: {
          capabilities: {
            speech: available,
            transcription: available,
            music_generation: available
          }
        }
      })
    );
    await page.route("**/api/v1/media/jobs", (route) => route.fulfill({ json: { items: [] } }));
    const requested = page.waitForRequest("**/api/v1/model-runtime");
    const editor =
      surface === "files"
        ? page.getByLabel(field, { exact: true })
        : page.getByRole("textbox", { name: field, exact: true });
    try {
      await page.goto("/?surface=" + surface, { waitUntil: "domcontentloaded" });
      await requested;
      const placeholder = page.getByText("Открываю рабочую область…", { exact: true });
      await expect(placeholder.or(editor).first()).toBeAttached();
      expect(await placeholder.count()).toBe(1);
      await expect(editor).toHaveCount(0);
      if (surface === "sound")
        await expect(page.getByLabel("Аудиофайл для расшифровки")).toHaveCount(0);
    } finally {
      gate.resolve();
    }
    if (surface === "files") {
      await editor.setInputFiles({
        name: "first.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("Name,Count\nOrbit,2")
      });
      await expect(page.getByRole("heading", { name: "first.csv", exact: true })).toBeVisible();
      return;
    }
    await editor.fill("Сохранить без отправки");
    await expect(editor).toHaveValue("Сохранить без отправки");
    if (surface === "sound")
      await expect(page.getByLabel("Аудиофайл для расшифровки")).toBeEnabled();
  });
}
