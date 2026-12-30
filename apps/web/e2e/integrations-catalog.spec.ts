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
  // Personal Telegram messages are distinct from the read-only bot identity template.
  await expect(
    panel
      .locator("article")
      .filter({ has: page.getByRole("heading", { name: "Telegram", exact: true }) })
  ).toContainText("В планах");
  for (const name of [
    "Telegram Bot API",
    "GitHub Projects",
    "Dropbox",
    "Google Tasks",
    "Microsoft Teams",
    "Linear"
  ]) {
    await expect(
      panel.locator("article").filter({ has: page.getByRole("heading", { name, exact: true }) })
    ).toContainText("Шаблон · Только чтение");
  }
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
  await gmail.getByRole("button", { name: /Доступ/ }).click();
  const retry = page.getByRole("button", { name: "Повторить проверку доступа" });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.click();
  await expect(page.getByRole("region", { name: "Подключения сервисов проекта" })).toContainText(
    "Вход подтверждён"
  );
  await expect(retry).toHaveCount(0);
});

test("read templates open the requested project tool and only report confirmed checks", async ({
  page
}) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({ json: { items: [{ id: "pilot", title: "Pilot", status: "ACTIVE" }] } })
  );
  let queries = 0;
  await page.route("**/api/v1/projects/pilot/integrations/services", (route) =>
    route.fulfill({
      json: {
        stopped: false,
        services: [
          {
            id: "linear",
            app: "Linear",
            operations: [{ id: "issues", kind: "read" }],
            configured: true
          },
          {
            id: "telegram-bot",
            app: "Telegram Bot API",
            operations: [{ id: "bot", kind: "read" }],
            configured: false
          },
          {
            id: "github-projects",
            app: "GitHub Projects",
            operations: [{ id: "projects", kind: "read" }],
            configured: true,
            last_success_at: queries ? "2026-12-27T15:00:00Z" : null
          }
        ]
      }
    })
  );
  await page.route(
    "**/api/v1/projects/pilot/integrations/services/*/tools/*/call",
    async (route) => {
      expect(route.request().url()).toContain("/github-projects/tools/projects/call");
      expect(route.request().postDataJSON()).toMatchObject({
        arguments: { organization: "octocat" }
      });
      queries++;
      await route.fulfill({
        json: { status: "EXECUTED", result: { data: { items: [{ title: "Sprint" }] } } }
      });
    }
  );
  await page.goto("/?surface=apps");
  const card = (name: string) =>
    page.locator("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const gh = card("GitHub Projects");
  await expect(gh).toContainText("Успешных проверок пока нет");
  await expect(card("Telegram Bot API")).toContainText("Нужен серверный доступ");
  await card("Telegram Bot API")
    .getByRole("button", { name: /Доступ/ })
    .click();
  const panel = page.getByRole("region", { name: "Подключения сервисов проекта" });
  await expect(panel).toContainText("нет активного подключения");
  await expect(panel.getByText("Задачи Linear", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Каталог", exact: true }).click();
  await gh.getByRole("button", { name: /Доступ/ }).click();
  await panel.getByText("Проекты организации", { exact: true }).click();
  await panel.getByLabel("Организация GitHub").fill("octocat");
  await panel.getByRole("button", { name: "Выполнить операцию" }).click();
  await expect(panel).toContainText("Sprint");
  await expect(panel).toContainText("Последняя успешная проверка");
  await page.getByRole("button", { name: "Каталог", exact: true }).click();
  await expect(gh).toContainText("Последняя успешная проверка");
  await expect(card("Linear")).toContainText("Успешных проверок пока нет");
  await page.getByLabel("Поиск приложений").fill("GitHub Projects");
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(gh).toBeVisible();
    expect(await gh.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    if (process.env.KOSMORA_CAPTURE_CATALOG)
      await gh.screenshot({
        path: process.env.KOSMORA_CAPTURE_CATALOG + "/catalog-" + width + ".png"
      });
  }
  expect(queries).toBe(1);
});
