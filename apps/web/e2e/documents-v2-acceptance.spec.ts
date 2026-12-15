import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { unzipSync, strFromU8 } from "fflate";

test("Documents 2.0 creates, edits, reloads, exports and reviews evidence with a mock model", async ({
  page,
  request
}, info) => {
  test.setTimeout(120000);
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Documents 2.0 acceptance", client_project_id: randomUUID() }
  });
  expect(created.status(), await created.text()).toBe(201);
  const project = ((await created.json()) as { project: { id: string } }).project.id;
  const policy = await request.put("/api/v1/projects/" + project + "/autonomy-profile", {
    data: { base_level: "A2", overrides: [], expected_version: 1 }
  });
  expect(policy.ok(), await policy.text()).toBe(true);
  const base = "/api/v1/projects/" + project + "/documents-v2";
  const source = randomUUID(),
    bytes = Buffer.from("DOCS-E2E-FIXTURE. Бюджет составляет 42000 рублей.");
  const hash = createHash("sha256").update(bytes).digest("hex");
  expect(
    (
      await request.post(base + "/sources", {
        data: { id: source, name: "budget.txt", bytes: bytes.length, sha256: hash }
      })
    ).status()
  ).toBe(201);
  expect(
    (
      await request.put(base + "/sources/" + source + "/chunks/0", {
        headers: {
          "content-type": "application/vnd.kosmora.document-chunk",
          "x-kosmora-chunk-sha256": hash
        },
        data: bytes
      })
    ).ok()
  ).toBe(true);
  expect((await request.post(base + "/sources/" + source + "/seal", { data: {} })).ok()).toBe(true);
  expect((await request.post(base + "/sources/" + source + "/extract", { data: {} })).ok()).toBe(
    true
  );
  await page.goto("/?project=" + project + "&surface=files");
  const studio = page.getByRole("region", { name: "Documents 2.0 — шаблоны" });
  await studio.getByRole("button", { name: "Открыть шаблоны", exact: true }).click();
  await expect(studio).toHaveCount(1);
  await studio.getByRole("button", { name: /Пустой документ/ }).click();
  await studio.getByLabel("Название документа", { exact: true }).fill("DOCS-E2E-FIXTURE");
  await studio.getByRole("button", { name: "Создать черновик", exact: true }).click();
  await studio
    .getByRole("button", { name: "Открыть созданный черновик «DOCS-E2E-FIXTURE»", exact: true })
    .click();
  const editor = studio.getByRole("region", { name: "Редактор Documents 2.0" });
  await editor
    .getByRole("textbox", { name: "Абзац 1", exact: true })
    .fill("Проверка экспорта: бюджет 42000 рублей.");
  await editor.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(editor.getByText("Редактор · версия 2", { exact: true })).toBeVisible();
  const exportPending = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Скачать DOCX", exact: true }).click();
  const exported = await exportPending;
  const docx = unzipSync(await readFile(await exported.path()));
  expect(strFromU8(docx["word/document.xml"]!)).toContain("42000 рублей");
  await exported.saveAs(info.outputPath("documents-v2-acceptance.docx"));
  const txtPending = page.waitForEvent("download");
  await editor.getByRole("button", { name: "Скачать TXT", exact: true }).click();
  const txt = await txtPending;
  expect(await readFile(await txt.path(), "utf8")).toContain("42000 рублей");
  await txt.saveAs(info.outputPath("documents-v2-acceptance.txt"));
  await page.reload();
  await studio.getByRole("button", { name: "Открыть документы", exact: true }).click();
  await studio.getByRole("button", { name: "DOCS-E2E-FIXTURE · v2", exact: true }).click();
  await expect(editor.getByRole("textbox", { name: "Абзац 1", exact: true })).toHaveValue(
    "Проверка экспорта: бюджет 42000 рублей."
  );
  await editor
    .getByText("Document Intelligence · сравнение источников и ИИ-критик", { exact: true })
    .click();
  const review = editor.getByRole("group", { name: "Рецензирование документа", exact: true });
  await expect(review.getByRole("combobox", { name: "Режим", exact: true })).toBeVisible();
  await review.getByRole("combobox", { name: "Режим", exact: true }).selectOption("semantic");
  await review.getByRole("button", { name: "Добавить диапазон источника", exact: true }).click();
  await review.getByRole("combobox", { name: "Источник", exact: true }).selectOption(source);
  await review
    .getByRole("textbox", { name: "Задание", exact: true })
    .fill("DOCS-E2E-FIXTURE бюджет");
  await review.getByRole("checkbox", { name: /Разрешаю передачу выбранных фрагментов/ }).check();
  await review.getByRole("button", { name: "Запустить анализ", exact: true }).click();
  const report = review.getByRole("button", { name: "Открыть отчёт", exact: true });
  await expect(report).toBeEnabled({ timeout: 60000 });
  await report.click();
  const result = review.getByRole("region", { name: "Отчёт рецензента" });
  await expect(result).toContainText("ТЕСТОВЫЙ ОТВЕТ: бюджет 42000 рублей.");
  await expect(result).toContainText("лексический резервный режим");
  await expect(result).toContainText("«42000 рублей»");
});
