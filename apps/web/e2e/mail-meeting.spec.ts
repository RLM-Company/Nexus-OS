import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
for (const flow of ["send", "cancel", "corrupt", "reconnect"] as const) {
  test("Koswork mail agenda, " + flow, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
    await page.route("**/api/v1/projects", (route) =>
      route.fulfill({ json: { items: [{ id: "pilot", title: "Pilot", status: "ACTIVE" }] } })
    );
    await page.route("**/api/v1/projects/pilot/integrations/services", (route) =>
      route.fulfill({
        json: {
          stopped: false,
          services: ["gmail", "google-calendar"].map((id) => ({
            id,
            app: id,
            operations: [],
            configured: true,
            account: { state: "connected", oauth_available: true }
          }))
        }
      })
    );
    const file = "Личная памятка\nЗакрытая смета\n";
    const sha256 = createHash("sha256").update(file).digest("hex");
    let draft: Record<string, unknown> | null = null;
    let count = 0,
      sends = 0,
      cancels = 0;
    await page.route("**/api/v1/projects/pilot/integrations/meetings**", async (route) => {
      const req = route.request(),
        op = new URL(req.url()).pathname.split("/").at(-1);
      const payload =
        req.method() === "POST" ? (req.postDataJSON() as Record<string, unknown>) : {};
      if (op === "meetings")
        return route.fulfill({
          json: { items: draft ? [{ ...draft, detached: flow === "reconnect" }] : [] }
        });
      if (op === "search") return route.fulfill({ json: ["m1"] });
      if (op === "preview") {
        expect(payload.message).toBe("m1");
        if (count) expect(payload.previous).toBe("revision-1");
        count++;
        draft = {
          ...payload,
          sha256,
          file: flow === "corrupt" ? "bad" : file,
          id: "draft" + count,
          version: "revision-" + count,
          status: "preview",
          can_invite: flow !== "reconnect",
          policy_allows_invite: true,
          detached: false,
          title: "Встреча",
          from: "Тест",
          guests: [payload.guests || "demo@example.org"],
          start: Date.parse("2030-10-12T10:00:00+03:00"),
          end: Date.parse("2030-10-12T10:30:00+03:00"),
          expires_at: Date.now() + 900000,
          task: null
        };
      } else if (op === "confirm") {
        expect(payload).toEqual({ version: "revision-2", sha256, confirm: true });
        sends++;
        draft = { ...draft, status: "uncertain" };
      } else if (op === "reconcile") {
        expect(payload).toEqual({ version: "revision-2" });
        draft = { ...draft, status: "verified" };
      } else if (op === "cancel") {
        cancels++;
        draft = null;
        return route.fulfill({ json: { status: "cancelled" } });
      } else if (op === "schedule") {
        draft = { ...draft, task: { due: Date.now() + 500000, state: "scheduled" } };
      }
      await route.fulfill({ json: draft });
    });
    const url = "/?surface=apps&integration_view=services";
    await page.goto(url);
    const title = page.getByText("Koswork · Из письма во встречу", { exact: true });
    await title.click();
    const panel = page.locator("details").filter({ has: title });
    const button = (name: string) => panel.getByRole("button", { name, exact: true });
    await panel.getByLabel("Поиск в Gmail").fill("запуск");
    await button("Найти письма").click();
    await button("m1").click();
    await panel.getByLabel("Искать свободное время с").fill("2030-10-12T10:00");
    await panel.getByLabel("Ваш часовой пояс").fill("Europe/Moscow");
    await panel.getByLabel("Часовой пояс гостей").fill("Asia/Tokyo");
    await button("Подготовить памятку и время").click();
    const send = button("Создать встречу и пригласить гостей");
    if (flow === "corrupt") {
      await expect(panel.getByRole("alert")).toContainText("SHA-256");
      await expect(send).toHaveCount(0);
      expect(sends).toBe(0);
      return;
    }
    if (flow === "reconnect") {
      await expect(panel).toContainText("с правом изменений");
      await expect(send).toHaveCount(0);
      await page.reload();
      await title.click();
      await expect(panel).toContainText("Доступ к прежнему подключению закрыт");
      await expect(panel.getByText("Личная памятка · TXT")).toHaveCount(0);
      await button("Отменить прежний черновик").click();
      await expect(panel).toContainText("Приглашение не отправлялось");
      expect(cancels).toBe(1);
      expect(sends).toBe(0);
      return;
    }
    await expect(send).toBeDisabled();
    await expect(panel).toContainText("Asia/Tokyo");
    await expect(panel).toContainText("Europe/Moscow");
    if (flow === "cancel") {
      await button("Отказаться от отправки").click();
      await expect(panel).toContainText("Приглашение не отправлялось");
      expect(cancels).toBe(1);
      expect(sends).toBe(0);
      return;
    }
    const download = page.waitForEvent("download");
    await button("Скачать памятку").click();
    expect(await readFile(await (await download).path(), "utf8")).toBe(file);
    await panel.getByRole("checkbox").check();
    await panel.getByLabel("Адреса гостей").fill("team@example.org");
    await expect(send).toHaveCount(0);
    await button("Пересчитать встречу").click();
    await expect(send).toBeDisabled();
    await expect(panel).toContainText("team@example.org");
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 960 });
      await expect(panel).toBeVisible();
      expect(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
      if (process.env.KOSMORA_CAPTURE_MEETING) {
        await page.setViewportSize({ width, height: 2240 });
        await panel.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
        await panel.screenshot({
          path: process.env.KOSMORA_CAPTURE_MEETING + "/meeting-" + width + ".png"
        });
        await page.setViewportSize({ width, height: 960 });
      }
    }
    await panel.getByRole("checkbox").check();
    await title.click();
    await title.click();
    await expect(panel.getByText("Гостям · team@example.org")).toHaveCount(0);
    await panel.getByRole("button", { name: /На проверке/ }).click();
    await expect(send).toBeDisabled();
    await panel.getByRole("checkbox").check();
    await send.click();
    await expect(panel).toContainText("Результат неизвестен");
    await expect(send).toHaveCount(0);
    await page.reload();
    await title.click();
    await panel.getByRole("button", { name: /Результат неизвестен/ }).click();
    await button("Сверить с календарём").click();
    await expect(panel).toContainText("Встреча проверена в календаре");
    await button("Напомнить на этом ПК за 15 минут").click();
    await expect(panel).toContainText("Напоминание ·");
    expect(sends).toBe(1);
  });
}
