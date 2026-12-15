import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { unzipSync, strFromU8 } from "fflate";
import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import { formaFixtureRecord } from "./fixtures/forma-model";

test.setTimeout(60000);

for (const concurrentEdit of [false, true]) {
  test(`Forma agent ${concurrentEdit ? "preserves the edited" : "applies a model to the"} Games scene`, async ({
    page,
    request
  }) => {
    let finish: (() => void) | undefined;
    const record = formaFixtureRecord("body = box(2,1,1)");
    await page.exposeFunction("formaRequest", async (input: { action: string }) => {
      if (input.action === "status") return { ok: true, installed: true, agent_supported: true };
      if (input.action === "history") return { ok: true, records: [] };
      if (input.action === "agent-status") return { ok: true, agent: null };
      if (input.action === "agent") {
        if (concurrentEdit)
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        return { ok: true, record, agent: null };
      }
      throw Error("Unexpected native action");
    });
    await page.addInitScript(() =>
      Object.assign(window, {
        kosmoraDesktopForma: {
          request: (input: unknown) =>
            (window as unknown as { formaRequest(value: unknown): Promise<unknown> }).formaRequest(
              input
            )
        }
      })
    );
    const { canvas } = await open(page, request);
    await canvas.getByRole("button", { name: "Пакет JSON" }).click();
    const source = canvas.getByRole("textbox", { name: "Исходный пакет игры" });
    const initial = {
      format: "kosmora.game-project.v2",
      title: "Исходная сцена",
      files: { scene_html: "<h2>Площадка</h2>", styles_css: "", game_js: "" },
      launch: { runtime: "web3d_sandbox", auto_start: false },
      assets: [],
      scenes: [{ id: "main", title: "Сцена", html: "<p>Площадка</p>" }],
      model: { name: "old.obj", format: "obj-lite", data: "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3" }
    };
    await source.fill(JSON.stringify(initial));
    const panel = canvas.getByRole("region", { name: "3D-моделирование Forma" });
    await panel
      .getByRole("textbox", { name: "Задача для 3D-агента" })
      .fill("Создай объект для сцены");
    await panel.getByRole("button", { name: "Запустить 3D-агента", exact: true }).click();
    if (concurrentEdit) {
      await expect.poll(() => !!finish).toBe(true);
      await canvas
        .getByRole("textbox", { name: "Название проекта", exact: true })
        .fill("Моя новая сцена");
      finish!();
      await expect(panel.getByText(/Файл или сцена изменились во время работы/)).toBeVisible();
    } else
      await expect(
        panel.getByText("Модель готова и добавлена в черновик сцены.", { exact: true })
      ).toBeVisible();
    await canvas.getByRole("button", { name: "Пакет JSON" }).click();
    const result = JSON.parse(await source.inputValue());
    expect(result.model.name).toBe(concurrentEdit ? "old.obj" : "model.obj");
    expect(result.title).toBe(concurrentEdit ? "Моя новая сцена" : initial.title);
  });
}
async function open(page: Page, request: APIRequestContext) {
  const created = await request.post("/api/v1/projects", {
    data: { initial_message: "Game development acceptance", client_message_id: randomUUID() }
  });
  expect(created.ok()).toBe(true);
  const id = ((await created.json()) as { project: { id: string } }).project.id;
  expect(
    (
      await request.put(`/api/v1/projects/${id}/autonomy-profile`, {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).ok()
  ).toBe(true);
  await page.goto(`/?surface=games&project=${id}`);
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  const options = page.getByRole("button", { name: "Движок и стиль" });
  await options.click();
  const engine = page.getByRole("combobox", { name: "Движок игры" });
  await expect(engine).toHaveValue("web3d_sandbox");
  await engine.selectOption("legacy");
  await options.click();
  await page
    .getByRole("textbox", { name: "Что создаём?", exact: true })
    .fill("E2E_GAME_SOURCE: разработай игру с собственной механикой");
  await page.getByRole("button", { name: "Создать игру", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Прототип готов" })).toBeVisible();
  await page.getByRole("button", { name: "Открыть игру в редакторе", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Редактор Canvas", exact: true });
  const code = canvas.getByRole("textbox", { name: "game.js", exact: true });
  await expect(code).toHaveValue(/game.onUpdate/);
  return { id, canvas, code, frame: page.frameLocator('iframe[title="Проект игры Kosmora"]') };
}

test("develops a custom game, versions source files and exports an offline source project", async ({
  page,
  request,
  browser
}, info) => {
  const { id, canvas, code, frame } = await open(page, request);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Артефакт создан");
  const original = await code.inputValue();
  await code.fill("");
  await expect(code).toBeVisible();
  await expect(canvas.getByRole("button", { name: "Запустить игру", exact: true })).toBeDisabled();
  await code.fill(original.replace("let x=80", "let x=160"));
  const edited = await code.inputValue();
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Сохранена новая версия");
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-status")).toHaveText("Игра запущена");
  await expect(frame.getByRole("list", { name: "Консоль игры" })).toContainText(
    "Source game ready"
  );
  const stage = frame.locator("#game-stage");
  await stage.evaluate((element) => element.scrollIntoView({ block: "center" }));
  const bounds = await stage.boundingBox();
  expect(bounds).not.toBeNull();
  const before = await page.screenshot({ clip: bounds! });
  await stage.focus();
  await page.keyboard.down("ArrowRight");
  await page.waitForTimeout(250);
  await page.keyboard.up("ArrowRight");
  expect((await page.screenshot({ clip: bounds! })).equals(before)).toBe(false);
  await page.screenshot({ path: info.outputPath("games-development.png"), fullPage: true });
  await canvas.getByRole("button", { name: "Остановить игру", exact: true }).click();
  await expect(page.locator('iframe[title="Проект игры Kosmora"]')).toHaveCount(0);
  const download = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать проект ZIP", exact: true }).click();
  const file = await download;
  const files = unzipSync(await readFile(await file.path()));
  expect(Object.keys(files).sort()).toEqual([
    "README.txt",
    "game.js",
    "index.html",
    "project.json",
    "scene.html",
    "styles.css"
  ]);
  expect(strFromU8(files["game.js"]!)).toBe(edited);
  const html = info.outputPath("index.html");
  const { writeFile } = await import("node:fs/promises");
  await writeFile(html, files["index.html"]!);
  const offline = await browser.newContext({ offline: true });
  try {
    const local = await offline.newPage();
    await local.goto(pathToFileURL(html).href);
    await local.getByRole("button", { name: "Запустить заново", exact: true }).click();
    await expect(local.locator("#game-status")).toHaveText("Игра запущена");
    await expect(local.locator("#game-log")).toContainText("Source game ready");
    await local.getByRole("button", { name: "Остановить", exact: true }).click();
    await expect(local.locator("#game-status")).toHaveText("Остановлено");
  } finally {
    await offline.close();
  }
  await page.reload();
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Редактор", exact: true }).click();
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /Звёздный пилот.*v2/ })
    .click();
  await expect(code).toHaveValue(edited);
});

test("isolates custom JavaScript from DOM and network, displays errors and terminates stuck code", async ({
  page,
  request
}) => {
  const { canvas, code, frame } = await open(page, request);
  const responses: string[] = [];
  page.on("response", (r) => {
    if (r.url().includes("game-exfil.invalid")) responses.push(r.url());
  });
  await canvas.getByRole("button", { name: "scene.html", exact: true }).click();
  await canvas
    .getByRole("textbox", { name: "scene.html", exact: true })
    .fill(
      '<h1>Safe scene</h1><meta http-equiv="refresh" content="0;url=https://game-exfil.invalid"><img src="https://game-exfil.invalid/img"><script>parent.__gameEscape=true</script>'
    );
  await canvas.getByRole("button", { name: "styles.css", exact: true }).click();
  await canvas
    .getByRole("textbox", { name: "styles.css", exact: true })
    .fill("body{background:#fff}</style><script>parent.__gameEscape=true</script><style>");
  await canvas.getByRole("button", { name: "game.js", exact: true }).click();
  await code.fill(`console.log('DOM='+typeof document+';WINDOW='+typeof window);
fetch('https://game-exfil.invalid/private').catch(()=>console.log('network-blocked'));
game.onUpdate=()=>{game.ctx.fillRect(0,0,20,20);};`);
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-log")).toContainText("DOM=undefined;WINDOW=undefined");
  await expect(frame.locator("#game-log")).toContainText("network-blocked");
  expect(responses).toEqual([]);
  expect(await page.evaluate(() => Reflect.get(window, "__gameEscape"))).toBeUndefined();
  expect(await page.locator('iframe[title="Проект игры Kosmora"]').getAttribute("sandbox")).toBe(
    "allow-scripts"
  );
  await code.fill("game.onUpdate=()=>{throw Error('real-game-error');};");
  await expect(page.locator('iframe[title="Проект игры Kosmora"]')).toHaveCount(0);
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-status")).toHaveText("Ошибка в game.js");
  await expect(frame.locator("#game-log")).toContainText("real-game-error");
  await code.fill("const broken = ;");
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-status")).toHaveText("Ошибка в game.js");
  await expect(frame.locator("#game-log")).toContainText("Unexpected");
  await code.fill("while(true){};");
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-status")).toHaveText("Код не отвечает: запуск остановлен", {
    timeout: 7000
  });
  // The host stays responsive even when the worker loops forever.
  await canvas.getByRole("button", { name: "Остановить игру", exact: true }).click();
  await expect(page.locator('iframe[title="Проект игры Kosmora"]')).toHaveCount(0);
});

test("binds a runtime error to game.js, fixes it and restarts the game", async ({
  page,
  request
}) => {
  const { canvas, code, frame } = await open(page, request);
  await code.fill("game.onUpdate=()=>{throw Error('diagnostic-game-error');};");
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-log")).toContainText("diagnostic-game-error");
  const diagnostic = page.getByRole("alert", { name: "Диагностика ошибки игры" });
  await expect(diagnostic).toContainText("game.js");
  await expect(diagnostic).toContainText("diagnostic-game-error");
  // Fix in the same editor: the stale session is invalidated, then an explicit
  // restart produces a healthy game without any new model request.
  await code.fill("game.onUpdate=()=>{game.ctx.fillRect(0,0,10,10);};");
  await expect(page.locator('iframe[title="Проект игры Kosmora"]')).toHaveCount(0);
  await expect(diagnostic).toHaveCount(0);
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-status")).toHaveText("Игра запущена");
  await expect(page.getByRole("alert", { name: "Диагностика ошибки игры" })).toHaveCount(0);
});

test("compares a selected game file against its saved version and never restarts on source revert", async ({
  page,
  request
}) => {
  const { id, canvas, code, frame } = await open(page, request);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Артефакт создан");
  const original = await code.inputValue();
  const edited = original.replace("let x=80", "let x=160");
  expect(edited).not.toBe(original);
  await canvas.getByRole("button", { name: "Запустить игру", exact: true }).click();
  await expect(frame.locator("#game-status")).toHaveText("Игра запущена");

  await code.fill(edited);
  await expect(page.locator('iframe[title="Проект игры Kosmora"]')).toHaveCount(0);
  await code.fill(original);
  // A reverted source must not revive the previous Worker without a user click.
  await expect(page.locator('iframe[title="Проект игры Kosmora"]')).toHaveCount(0);
  await canvas.getByRole("button", { name: "Сравнить файл", exact: true }).click();
  const diff = canvas.getByRole("region", { name: "Сравнение текста", exact: true });
  await expect(diff).toContainText("Содержимое совпадает побайтно.");

  await code.fill(edited);
  await expect(diff).toContainText("Добавлено строк: 1; удалено строк: 1.");
  await canvas.getByRole("button", { name: "styles.css", exact: true }).click();
  await expect(diff).toContainText("Содержимое совпадает побайтно.");
  await canvas.getByRole("button", { name: "game.js", exact: true }).click();
  await expect(diff).toContainText("Добавлено строк:");

  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Сохранена новая версия");
  // Saving starts a new per-version edit session, so comparison is re-opened explicitly.
  await canvas.getByRole("button", { name: "Сравнить файл", exact: true }).click();
  await expect(diff).toContainText("Содержимое совпадает побайтно.");
  const zipDownload = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать проект ZIP", exact: true }).click();
  const zip = unzipSync(await readFile(await (await zipDownload).path()));
  expect(strFromU8(zip["game.js"]!)).toBe(edited);
  const projectData = JSON.parse(strFromU8(zip["project.json"]!)) as {
    files: { name: string; content: string }[];
  };
  expect(projectData.files.find((entry) => entry.name === "game.js")?.content).toBe(edited);

  await page.reload();
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Редактор", exact: true }).click();
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /Звёздный пилот.*v2/ })
    .click();
  await expect(code).toHaveValue(edited);
});

test("undo and redo affect only the selected game file; saving and reload keep both edits", async ({
  page,
  request
}) => {
  const { id, canvas, code } = await open(page, request);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Артефакт создан");
  const originalCode = await code.inputValue();
  const changedCode = originalCode.replace("let x=80", "let x=240");
  expect(changedCode).not.toBe(originalCode);
  const undo = canvas.getByRole("button", { name: "Отменить правку файла", exact: true });
  const redo = canvas.getByRole("button", { name: "Повторить правку файла", exact: true });
  await expect(undo).toBeDisabled();
  await code.fill(changedCode);
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(code).toHaveValue(originalCode);
  await redo.click();
  await expect(code).toHaveValue(changedCode);

  await canvas.getByRole("button", { name: "styles.css", exact: true }).click();
  const styles = canvas.getByRole("textbox", { name: "styles.css", exact: true });
  const originalStyles = await styles.inputValue();
  const changedStyles = originalStyles + "\n#game-stage { border: 1px solid #222; }";
  await styles.fill(changedStyles);
  await undo.click();
  await expect(styles).toHaveValue(originalStyles);
  await redo.click();
  await expect(styles).toHaveValue(changedStyles);

  await canvas.getByRole("button", { name: "game.js", exact: true }).click();
  await expect(code).toHaveValue(changedCode);
  await undo.click();
  await expect(code).toHaveValue(originalCode);
  await canvas.getByRole("button", { name: "styles.css", exact: true }).click();
  await expect(styles).toHaveValue(changedStyles);
  await canvas.getByRole("button", { name: "game.js", exact: true }).click();
  await redo.click();
  await expect(code).toHaveValue(changedCode);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Сохранена новая версия");
  // The new persisted version is the next undo boundary, even if source bytes match.
  await expect(undo).toBeDisabled();
  await page.reload();
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Редактор", exact: true }).click();
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /Звёздный пилот.*v2/ })
    .click();
  await expect(code).toHaveValue(changedCode);
  await canvas.getByRole("button", { name: "styles.css", exact: true }).click();
  await expect(styles).toHaveValue(changedStyles);
});

test("recovers source from exact ZIP without executing it and refuses invalid or unapproved replacements", async ({
  page,
  request
}) => {
  const { id, canvas, code } = await open(page, request);
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Артефакт создан");
  const original = await code.inputValue();
  const edited = original.replace("let x=80", "let x=240");
  expect(edited).not.toBe(original);

  const downloaded = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать проект ZIP", exact: true }).click();
  const zip = await readFile(await (await downloaded).path());
  const input = canvas.getByLabel("Восстановить ZIP проекта", { exact: true });
  await code.fill(edited);
  await input.setInputFiles({
    name: "corrupt.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("not a ZIP archive")
  });
  await expect(canvas.getByRole("alert")).toContainText("Архив отклонён");
  await expect(code).toHaveValue(edited);

  const restoreFile = {
    name: "kosmora-game-source.zip",
    mimeType: "application/zip",
    buffer: zip
  };
  const denied = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
  await input.setInputFiles(restoreFile);
  await denied;
  await expect(code).toHaveValue(edited);

  const accepted = page.waitForEvent("dialog").then((dialog) => dialog.accept());
  await input.setInputFiles(restoreFile);
  await accepted;
  await expect(code).toHaveValue(original);
  await expect(page.locator('iframe[title="Проект игры Kosmora"]')).toHaveCount(0);
  await expect(canvas.getByRole("button", { name: "Запустить игру", exact: true })).toBeEnabled();
  await canvas.getByRole("button", { name: "Сохранить версию", exact: true }).click();
  await expect(canvas.getByRole("status")).toContainText("Сохранена новая версия");

  await page.reload();
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Редактор", exact: true }).click();
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /Звёздный пилот.*v2/ })
    .click();
  await expect(code).toHaveValue(original);
});

test("renders an OBJ-lite package in the Games editor and restores its assets from export", async ({
  page,
  request
}) => {
  const { id, canvas, frame } = await open(page, request);
  await canvas.getByRole("button", { name: "Пакет JSON" }).click();
  const source = canvas.getByRole("textbox", { name: "Исходный пакет игры" });
  const initial = {
    format: "kosmora.game-project.v2",
    title: "Закупочная сцена",
    files: {
      scene_html: "<h2>Площадка</h2>",
      styles_css: "body{color:#151515}",
      game_js: "throw new Error('game.js should stay inert');"
    },
    launch: { runtime: "web3d_sandbox", auto_start: false },
    assets: [{ name: "receipt.txt", media_type: "text/plain", data_base64: "MTkgNzAw" }],
    scenes: [{ id: "main", title: "Исходная сцена", html: "<p>Проверка содержимого</p>" }],
    model: {
      name: "triangle.obj",
      format: "obj-lite",
      data: "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3"
    }
  };
  await source.fill(JSON.stringify(initial));
  const display = canvas.getByRole("button", { name: "Показать модель и сцену" });
  await display.click();
  const model = frame.getByRole("img", { name: "Модель OBJ-lite: triangle.obj" });
  await expect(model).toBeVisible();
  await expect(frame.getByText("19 700", { exact: true })).toBeVisible();
  const rendered = await model.getAttribute("src");
  expect(rendered).toMatch(/^data:image\/png;base64,/);
  expect(await page.locator('iframe[title="Проект игры Kosmora"]').getAttribute("sandbox")).toBe(
    ""
  );
  const edited = {
    ...initial,
    model: { ...initial.model, data: initial.model.data.replace("v 1 0 0", "v 1.5 0 0") },
    scenes: [{ ...initial.scenes[0]!, title: "Исправленная сцена" }]
  };
  const value = JSON.stringify(edited, null, 2);
  await source.fill(value);
  await expect(model).toHaveCount(0);
  await display.click();
  await expect(frame.getByRole("heading", { name: "Исправленная сцена" })).toBeVisible();
  await expect(model).not.toHaveAttribute("src", rendered!);
  await canvas.getByRole("button", { name: "Сохранить версию" }).click();
  await expect(canvas.getByRole("status")).toContainText("Артефакт создан");
  const downloading = page.waitForEvent("download");
  await canvas.getByRole("button", { name: "Скачать проект ZIP" }).click();
  const archive = await readFile(await (await downloading).path());
  const entries = unzipSync(archive);
  expect(JSON.parse(strFromU8(entries["project.json"]!))).toEqual(edited);
  expect(strFromU8(entries["index.html"]!)).toContain("19 700");
  await page.reload();
  await page.getByRole("combobox", { name: "Проект игры", exact: true }).selectOption(id);
  await page.getByRole("button", { name: "Редактор", exact: true }).click();
  await canvas
    .getByRole("navigation", { name: "Артефакты проекта" })
    .getByRole("button", { name: /Звёздный пилот.*v1/ })
    .click();
  await canvas.getByRole("button", { name: "Пакет JSON" }).click();
  await expect(source).toHaveValue(value);
  await source.fill(JSON.stringify(initial));
  page.once("dialog", (dialog) => void dialog.accept());
  await canvas.getByLabel("Восстановить ZIP проекта").setInputFiles({
    name: "source.zip",
    mimeType: "application/zip",
    buffer: archive
  });
  await expect(canvas.getByRole("textbox", { name: "game.js", exact: true })).toBeVisible();
  await canvas.getByRole("button", { name: "Пакет JSON" }).click();
  await expect(source).toHaveValue(value);
});
