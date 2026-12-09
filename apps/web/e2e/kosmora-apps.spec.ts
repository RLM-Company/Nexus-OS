import { expect, test } from "@playwright/test";
test("runs a generated app in an opaque sandbox and restores explicitly saved state", async ({
  page,
  request
}) => {
  const response = await request.get("/api/v1/adaptive-ui");
  expect(response.ok()).toBe(true);
  const original = (await response.json()) as {
    owner_scope: string;
    settings: {
      version: number;
      active: string;
      profiles: Array<{ name: string; widgets: unknown[] }>;
    };
  };
  const app = {
    version: 1,
    initial: { count: 0, target: 10 },
    controls: [
      { kind: "text", text: "</script><img src=x onerror=alert(1)>" },
      { kind: "input", key: "target", label: "Цель" },
      { kind: "output", label: "Выполнено", value: { var: "count" } },
      {
        kind: "button",
        label: "+1",
        actions: [{ set: "count", value: { op: "add", args: [{ var: "count" }, 1] } }]
      }
    ]
  };
  const widget = { id: "e2e-mini-app", kind: "app", title: "Тестовый трекер", width: 2, app };
  const next = {
    ...original.settings,
    profiles: original.settings.profiles.map((p) =>
      p.name === original.settings.active ? { ...p, widgets: [widget] } : p
    )
  };
  expect(
    (
      await request.put("/api/v1/adaptive-ui", {
        data: { owner_scope: original.owner_scope, settings: next }
      })
    ).ok()
  ).toBe(true);
  try {
    await page.goto("/desktop");
    await page.getByRole("button", { name: "Запустить приложение", exact: true }).click();
    const iframe = page.locator('iframe[title="Тестовый трекер"]');
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    const appFrame = page.frameLocator('iframe[title="Тестовый трекер"]');
    await expect(
      appFrame.getByText("</script><img src=x onerror=alert(1)>", { exact: true })
    ).toBeVisible();
    await expect(appFrame.locator("img")).toHaveCount(0);
    await appFrame.getByRole("button", { name: "+1", exact: true }).click();
    await expect(appFrame.locator("output")).toHaveText("1");
    await page.getByRole("button", { name: "Сохранить состояние", exact: true }).click();
    await expect
      .poll(async () => {
        const saved = (await (await request.get("/api/v1/adaptive-ui")).json()) as {
          settings: { profiles: Array<{ widgets: Array<{ app_state?: { count: number } }> }> };
        };
        return saved.settings.profiles.flatMap((p) => p.widgets).find((w) => w.app_state)?.app_state
          ?.count;
      })
      .toBe(1);
    await page.reload();
    await page.getByRole("button", { name: "Запустить приложение", exact: true }).click();
    await expect(appFrame.locator("output")).toHaveText("1");
    await page.getByRole("button", { name: "Остановить", exact: true }).click();
    await expect(iframe).toHaveCount(0);
  } finally {
    const current = (await (await request.get("/api/v1/adaptive-ui")).json()) as {
      settings: { version: number };
    };
    expect(
      (
        await request.put("/api/v1/adaptive-ui", {
          data: {
            owner_scope: original.owner_scope,
            settings: { ...original.settings, version: current.settings.version }
          }
        })
      ).ok()
    ).toBe(true);
  }
});
