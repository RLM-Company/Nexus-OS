import { expect, test } from "@playwright/test";

test("falls back safely from an invalid persisted workspace surface", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("cosmora:workspace-surface", "javascript:invalid-surface");
  });

  await page.goto("/");

  await expect(page.locator(".topbar .eyebrow")).toHaveText("Обычный чат");
  await expect(page.locator(".topbar h1")).toHaveText("Новый чат");
  await expect
    .poll(async () => page.evaluate(() => window.localStorage.getItem("cosmora:workspace-surface")))
    .toBe("manager");
});

test("recovers from malformed persisted sidebar section state", async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("cosmora:sidebar-sections", "{not-valid-json");
  });

  await page.goto("/");

  await expect(page.getByRole("button", { name: /Чаты/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: /Проекты/ })).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expect
    .poll(async () => page.evaluate(() => window.localStorage.getItem("cosmora:sidebar-sections")))
    .toBe('{"chats":true,"projects":true}');
});

test("retires the legacy Studio toggle without losing chat and project preferences", async ({
  page
}) => {
  await page.addInitScript(() =>
    localStorage.setItem(
      "cosmora:sidebar-sections",
      JSON.stringify({ chats: false, projects: true, studio: true })
    )
  );
  await page.goto("/");
  await expect(page.getByRole("button", { name: /Чаты/ })).toHaveAttribute(
    "aria-expanded",
    "false"
  );
  await expect(page.getByRole("button", { name: /Проекты/ })).toHaveAttribute(
    "aria-expanded",
    "true"
  );
  await expect(page.locator(".sidebar-tools").getByText("Kosmora Studio")).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("cosmora:sidebar-sections")))
    .toBe('{"chats":false,"projects":true}');
});
