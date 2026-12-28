import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { SourceExclusionsView } from "@cosmora/contracts";

test("Deep Research compares two project files, navigates exact fragments and revokes exports", async ({
  page,
  request
}) => {
  test.setTimeout(150000);
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Сравнение предложений", client_project_id: randomUUID() }
  });
  expect(created.status()).toBe(201);
  const project = ((await created.json()) as { project: { id: string } }).project.id;
  const base = "/api/v1/projects/" + project;
  await expect(
    await request.put(base + "/autonomy-profile", {
      data: { base_level: "A2", overrides: [], expected_version: 1 }
    })
  ).toBeOK();
  async function add(name: string, text: string) {
    const store = base + "/document-library";
    const staged = await request.post(store, {
      headers: {
        "content-type": "application/octet-stream",
        "x-kosmora-file-name": encodeURIComponent(name)
      },
      data: Buffer.from(text)
    });
    expect(staged.status(), await staged.text()).toBe(201);
    const id = ((await staged.json()) as { id: string }).id;
    await expect(
      await request.put(store + "/" + id + "/index", { data: { pages: [{ page: null, text }] } })
    ).toBeOK();
    return id;
  }
  const long = "Предложение_для_закупки_Orion_с_доставкой_до_распределительного_центра.txt";
  const a = await add(long, "Закупка Orion для команды стоит 240 рублей.");
  const b = await add("Новый прайс.txt", "Закупка Orion для команды стоит 270 рублей.");
  await add("Приложение.txt", "Срок заказа");
  const question = "Закупка Orion: какая цена указана с 1 декабря?";
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/research-workspace");
  const form = page
    .locator("form")
    .filter({ has: page.getByRole("button", { name: "Исследовать", exact: true }) });
  await form.getByRole("combobox", { name: "Проект", exact: true }).selectOption(project);
  await form.getByRole("combobox", { name: "Режим поиска" }).selectOption("deep_research");
  const files = form.getByRole("group", { name: "Документы проекта" });
  const first = files.getByLabel(long);
  await first.focus();
  await page.keyboard.press("Space");
  await expect(first).toBeChecked();
  await files.getByLabel("Новый прайс.txt").check();
  await expect(files.getByLabel("Приложение.txt")).toBeDisabled();
  await form.getByPlaceholder("Как менялась технология…?").fill(question);
  await form.getByLabel("Утвердить собственный план поиска").check();
  async function checkLayout(name: string) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
    ).toBeLessThanOrEqual(1);
    const dir = process.env.KOSMORA_RESEARCH_SCREENSHOTS;
    if (dir) await page.screenshot({ path: join(dir, name + ".png"), animations: "disabled" });
  }
  await files.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await checkLayout("choose");
  await page.setViewportSize({ width: 390, height: 844 });
  await files.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await checkLayout("narrow");
  await page.setViewportSize({ width: 1366, height: 900 });
  const pending = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v1/research"
  );
  await form.getByRole("button", { name: "Исследовать", exact: true }).click();
  const started = await pending;
  expect(started.status(), await started.text()).toBe(201);
  expect(
    (
      started.request().postDataJSON() as { project_document_ids: string[] }
    ).project_document_ids.sort()
  ).toEqual([a, b].sort());
  const id = ((await started.json()) as { id: string }).id;
  const report = page.getByRole("region", { name: "Сверка с документами" });
  await expect(report.getByText("Возможные расхождения")).toBeVisible({ timeout: 30000 });
  const nav = page.getByRole("navigation", { name: "Разделы отчёта" });
  await expect(nav.getByRole("link")).toHaveCount(4);
  await nav.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
  await checkLayout("navigation");
  await nav.getByRole("link", { name: "Документы", exact: true }).click();
  await expect(page.locator(":target")).toHaveAttribute("aria-label", "Сверка с документами");
  await report.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await checkLayout("report");
  await report.getByRole("link", { name: "D1:E1" }).first().click();
  await expect(page.locator(":target")).toContainText("Закупка Orion");
  for (const [name, extension] of [
    ["Markdown", "md"],
    ["HTML", "html"]
  ] as const) {
    const waiting = page.waitForEvent("download");
    await report.getByRole("button", { name, exact: true }).click();
    const download = await waiting;
    expect(download.suggestedFilename()).toBe("kosmora-research-" + id + "." + extension);
    const content = await readFile(await download.path(), "utf8");
    expect(content).toContain("240 рублей");
    expect(content).toContain("excerpt-D2-E1");
  }
  await page.reload();
  await expect(report).toContainText("240 рублей");
  await expect(report).toContainText("270 рублей");
  await page.setViewportSize({ width: 390, height: 844 });
  await report.evaluate((el) => el.scrollIntoView({ block: "start", behavior: "instant" }));
  await checkLayout("report-narrow");
  const settings = base + "/sources/exclusions";
  const state = (await (await request.get(settings)).json()) as SourceExclusionsView;
  await expect(
    await request.put(settings, {
      data: {
        expected_version: state.version,
        exclusions: [
          {
            source_kind: "document_file",
            source_id: a,
            reason: "fixture",
            excluded_at: new Date().toISOString()
          }
        ]
      }
    })
  ).toBeOK();
  await report.getByRole("button", { name: "Markdown", exact: true }).click();
  await expect(report.getByRole("alert")).toContainText("Источник недоступен");
  await expect(report).not.toContainText("240 рублей");
  await page.reload();
  await expect(report.getByRole("alert")).toContainText("Источник недоступен");
  await expect(report).not.toContainText("240 рублей");
  for (const format of ["md", "html"]) {
    const response = await request.get("/api/v1/research/" + id + "/export/" + format);
    expect(response.status()).toBe(409);
    expect(await response.text()).not.toContain("240 рублей");
  }
});
