import { expect, test } from "@playwright/test";

/** Stage-three: the integrations catalog must match shipped code, not a
 * hardcoded preview flag. Connection state comes from the connector registry. */
test("catalog shows implemented integrations and honest connector state", async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("kosmora:profile-onboarding.v1", "done");
      localStorage.removeItem("cosmora:workspace-surface");
    } catch {
      /* Storage may be unavailable. */
    }
  });
  await page.route("**/api/v1/integrations/status", (route) =>
    route.fulfill({
      json: {
        project_id: "p",
        connectors: [
          {
            id: "github",
            app: "GitHub",
            state: "not_connected",
            transport_wired: false,
            operations: 2
          },
          {
            id: "google-drive",
            app: "Google Drive",
            state: "not_connected",
            transport_wired: false,
            operations: 2
          },
          {
            id: "office",
            app: "Office",
            state: "not_connected",
            transport_wired: false,
            operations: 6
          }
        ]
      }
    })
  );
  let driveState: "connected" | "disconnected" | "unavailable" = "disconnected";
  await page.route("**/api/v1/storage/drive", (route) =>
    route.fulfill({
      json: {
        configured: driveState !== "unavailable",
        state: driveState,
        can_disconnect: driveState === "connected",
        can_retry: false,
        archive_count: 0,
        pending_count: 0
      }
    })
  );
  await page.goto("/?surface=apps");
  const panel = page.locator(".capability-workspace");
  await expect(panel.getByRole("heading", { name: "Интеграции" })).toBeVisible();
  // Google Drive is implemented (not "planned") and links to its settings.
  const drive = panel.locator("article").filter({ hasText: "Google Drive" });
  await expect(drive.getByTitle("Настроить", { exact: true })).toBeVisible();
  await expect(drive).not.toContainText("В планах");
  await expect(drive.getByRole("link", { name: "Настроить Drive" })).toHaveAttribute(
    "href",
    "/personal-settings#drive-storage"
  );
  await expect(drive).toContainText("Ожидает подключения владельца");
  driveState = "connected";
  await page.reload();
  await expect(drive.getByText("Подключён", { exact: true }).first()).toBeVisible();
  await expect(drive.getByTitle("Подключено", { exact: true })).toBeVisible();
  driveState = "unavailable";
  await page.reload();
  await expect(drive.getByText("Подключение Drive недоступно", { exact: true })).toBeVisible();
  // Office is present from the connector registry.
  await expect(
    panel.locator("article").filter({ hasText: "Office" }).getByTitle("Настроить", { exact: true })
  ).toBeVisible();
  // Telegram is still honestly marked as unsupported.
  await expect(panel.locator("article").filter({ hasText: "Telegram" })).toContainText("В планах");
});

test("catalog reflects account access for the selected project", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const projects = ["catalog-a", "catalog-b"].map((id) => ({ id, title: id, status: "ACTIVE" }));
  await page.route("**/api/v1/projects", (route) => route.fulfill({ json: { items: projects } }));
  let fail = false;
  await page.route("**/api/v1/projects/*/integrations/services", (route) => {
    if (fail) return route.fulfill({ status: 503 });
    const connected = route.request().url().includes("/catalog-a/");
    return route.fulfill({
      json: {
        stopped: false,
        services: [
          {
            id: "gmail",
            app: "Gmail",
            configured: connected,
            operations: [],
            account: { oauth_available: true, state: connected ? "connected" : "reauth_required" }
          },
          {
            id: "google-calendar",
            app: "Google Calendar",
            configured: false,
            operations: [],
            account: { oauth_available: false, state: "disconnected" }
          }
        ]
      }
    });
  });
  await page.goto("/?surface=apps");
  const gmail = page
    .locator("article")
    .filter({ has: page.getByRole("heading", { name: "Gmail" }) });
  const calendar = page.locator("article").filter({
    has: page.getByRole("heading", { name: "Google Calendar" })
  });
  await expect(gmail.getByText("Подключён", { exact: true }).first()).toBeVisible();
  await expect(calendar).toContainText("OAuth требует настройки");
  const gitlab = page.getByRole("link", { name: /Настроить GitLab/ });
  await expect(gitlab).toHaveAttribute("href", "/custom-integrations/catalog-a?preset=gitlab");
  const project = page.getByRole("combobox", { name: "Проект для интеграций" });
  await project.click();
  await page.getByRole("option", { name: "catalog-b", exact: true }).click();
  await expect(gmail).toContainText("Доступ истёк или отозван");
  await expect(gitlab).toHaveAttribute("href", "/custom-integrations/catalog-b?preset=gitlab");
  fail = true;
  await project.click();
  await page.getByRole("option", { name: "catalog-a", exact: true }).click();
  await expect(gmail).toContainText("Не удалось проверить доступ");
});
