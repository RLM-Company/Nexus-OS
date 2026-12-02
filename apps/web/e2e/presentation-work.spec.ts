import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";

test("generates a durable presentation through Work, reviews it and exports editable PPTX without duplicate import", async ({
  page,
  request
}, testInfo) => {
  const created = await request.post("/api/v1/projects", {
    data: { initial_message: "Presentation fixture", client_message_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string; title: string } };
  expect(
    (
      await request.put(`/api/v1/projects/${project.id}/autonomy-profile`, {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  await page.goto("/presentations");
  await page.getByText("Создать презентацию с ИИ", { exact: true }).click();
  await expect(page.getByLabel("Проект для презентации")).toContainText(project.title);
  await page.getByLabel("Проект для презентации").selectOption(project.id);
  await page.getByLabel("Тема и требования").fill("E2E_PRESENTATION_WORK: законы Ньютона");
  await page.getByLabel("Количество слайдов").selectOption("3");
  await page.getByLabel("Разрешаю до трёх запросов", { exact: false }).check();
  await page.getByRole("button", { name: "Создать слайды", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Проверить слайды из presentation.json", exact: true })
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Проверить слайды из presentation.json", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Открыть в редакторе", exact: true })
  ).toBeDisabled();
  await expect(page.getByText("Проверка слайдов · 3 слайдов", { exact: true })).toBeVisible();
  await page.getByLabel("Проверил все слайды и заметки", { exact: false }).check();
  await page.route("**/api/v1/presentations/from-work", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort("failed");
    await page.unroute("**/api/v1/presentations/from-work");
  });
  await page.getByRole("button", { name: "Открыть в редакторе", exact: true }).click();
  await expect(page.getByRole("alert").last()).toBeVisible();
  await page.getByRole("button", { name: "Открыть в редакторе", exact: true }).click();
  const editor = page.getByRole("region", { name: "Редактор презентации", exact: true });
  await expect(editor.getByLabel("Заголовок", { exact: true })).toHaveValue("Законы Ньютона");
  await expect(editor.getByText(/Источник: Work/)).toBeVisible();
  const list = await request.get("/api/v1/presentations");
  const decks = ((await list.json()) as { items: { title: string }[] }).items.filter(
    (item) => item.title === "Проверка слайдов"
  );
  expect(decks).toHaveLength(1);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать PPTX", exact: true }).click();
  const originalPath = testInfo.outputPath("work-original.pptx");
  await (await download).saveAs(originalPath);
  const originalBytes = await readFile(originalPath);
  const zip = unzipSync(new Uint8Array(originalBytes));
  expect(strFromU8(zip["ppt/slides/slide1.xml"]!)).toContain("Законы Ньютона");
  expect(strFromU8(zip["ppt/notesSlides/notesSlide1.xml"]!)).toContain(
    "Заметки &amp; &lt;текст&gt;"
  );
  await editor.getByRole("button", { name: /Второй закон/ }).click();
  await expect(editor.getByLabel("Заголовок", { exact: true })).toHaveValue("Второй закон");
  await editor.getByLabel("Заголовок", { exact: true }).fill("Второй закон · проверенная правка");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" && response.url().includes("/api/v1/presentations/")
  );
  await page.getByRole("button", { name: "Сохранить", exact: true }).click();
  expect((await saved).status()).toBe(200);
  const editedDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Скачать PPTX", exact: true }).click();
  const editedPath = testInfo.outputPath("work-edited.pptx");
  await (await editedDownload).saveAs(editedPath);
  const editedBytes = await readFile(editedPath);
  const edited = unzipSync(new Uint8Array(editedBytes));
  const pptxType = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  await testInfo.attach("original", { path: originalPath, contentType: pptxType });
  await testInfo.attach("edited", { path: editedPath, contentType: pptxType });
  expect(edited["ppt/slides/slide1.xml"]).toEqual(zip["ppt/slides/slide1.xml"]);
  expect(edited["ppt/slides/slide3.xml"]).toEqual(zip["ppt/slides/slide3.xml"]);
  expect(edited["ppt/notesSlides/notesSlide1.xml"]).toEqual(zip["ppt/notesSlides/notesSlide1.xml"]);
  expect(strFromU8(edited["ppt/slides/slide2.xml"]!)).toContain(
    "Второй закон · проверенная правка"
  );
  await page.reload();
  await page
    .getByRole("button", { name: /Проверка слайдов/ })
    .first()
    .click();
  await expect(editor.getByLabel("Заголовок", { exact: true })).toHaveValue("Законы Ньютона");
  await editor.getByRole("button", { name: /Второй закон · проверенная правка/ }).click();
  await expect(editor.getByLabel("Заголовок", { exact: true })).toHaveValue(
    "Второй закон · проверенная правка"
  );
  const works = (
    (await (await request.get(`/api/v1/projects/${project.id}/work`)).json()) as {
      items: { model_requests: number }[];
    }
  ).items;
  expect(works).toHaveLength(1);
  expect(works[0]!.model_requests).toBe(3);
});
