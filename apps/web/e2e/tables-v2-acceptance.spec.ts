import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { unzipSync, strFromU8 } from "fflate";

test("Tables 2.0 saves and reloads a complete workbook and exports both sheets", async ({
  page,
  request
}, info) => {
  const project = randomUUID();
  expect(
    (
      await request.post("/api/v1/projects/empty", {
        data: { client_project_id: project, title: "Tables 2.0 acceptance" }
      })
    ).ok()
  ).toBe(true);
  const settings = {
    types: ["number"],
    columns: [0],
    filters: [],
    sort: null,
    group: null,
    measure: 0,
    chart: { kind: "scatter", x: 0, y: 0 }
  };
  const book = {
    schema: "kosmora.studio.workbook",
    version: 1,
    name: "Acceptance book",
    active_sheet: "a",
    sheets: [
      {
        id: "a",
        name: "Source",
        table: { delimiter: ",", headers: ["Amount"], rows: [["42"]] },
        settings
      },
      {
        id: "b",
        name: "Total",
        table: { delimiter: ",", headers: ["Total"], rows: [["='Source'!A2*2"]] },
        settings: {
          ...settings,
          formula_cells: [{ row: 0, column: 0 }],
          cell_styles: [{ row: 0, column: 0, style: { bold: true, background: "#ABCDEF" } }]
        }
      }
    ]
  };
  await page.goto("/?project=" + project + "&surface=files");
  await page.getByRole("button", { name: "Таблицы и диаграммы", exact: true }).click();
  await page.getByLabel("Открыть таблицу или сохранённый проект").setInputFiles({
    name: "book.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(book))
  });
  const sheets = page.getByRole("region", { name: "Листы книги", exact: true });
  await sheets.getByRole("button", { name: "Total", exact: true }).click();
  await expect(page.getByRole("cell", { name: "84", exact: true })).toBeVisible();
  const panel = page.getByRole("region", { name: "Таблицы проекта", exact: true });
  await panel.getByRole("button", { name: "Сохранить в проекте", exact: true }).click();
  await expect(panel).toContainText("версия 1");
  const base = "/api/v1/projects/" + project + "/tables";
  const list = await (await request.get(base)).json();
  const id = list.items[0].id;
  const saved = JSON.parse((await (await request.get(base + "/" + id)).json()).revision.content);
  expect(saved.sheets).toEqual(book.sheets);
  expect(saved.active_sheet).toBe("b");
  await page.reload();
  await page.getByRole("button", { name: "Таблицы и диаграммы", exact: true }).click();
  const library = page.locator("details.sheet-library");
  if (!(await library.evaluate((el) => el.hasAttribute("open"))))
    await library.locator("summary").click();
  await panel.getByLabel("Сохранённые таблицы").selectOption(id);
  await panel.getByRole("button", { name: "Открыть таблицу проекта", exact: true }).click();
  await expect(page.getByRole("cell", { name: "84", exact: true })).toBeVisible();
  const pending = page.waitForEvent("download");
  await sheets
    .getByRole("button", { name: "Скачать всю книгу XLSX (значения)", exact: true })
    .click();
  const file = await pending,
    zip = unzipSync(await readFile(await file.path()));
  expect(strFromU8(zip["xl/worksheets/sheet1.xml"]!)).toContain("<v>42</v>");
  expect(strFromU8(zip["xl/worksheets/sheet2.xml"]!)).toContain("<v>84</v>");
  expect(strFromU8(zip["xl/styles.xml"]!)).toContain("FFABCDEF");
  expect(strFromU8(zip["xl/workbook.xml"]!)).toContain('name="Source"');
  expect(strFromU8(zip["xl/workbook.xml"]!)).toContain('name="Total"');
  await file.saveAs(info.outputPath("tables-v2-acceptance.xlsx"));
  const afterExport = JSON.parse(
    (await (await request.get(base + "/" + id)).json()).revision.content
  );
  expect(afterExport).toEqual(saved);
});
