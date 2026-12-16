import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type { ManagerWork } from "@cosmora/contracts";
import { indexSupplierScan } from "./supplier-scan-fixture";

const requireOffice = createRequire(resolve(process.cwd(), "package.json"));
const office = requireOffice("../../desktop/windows/workspace/office-document.cjs") as {
  buildOfficeDocument(action: unknown): { buffer: Buffer };
};
const sha256 = (value: Buffer) => createHash("sha256").update(value).digest("hex");

function originals() {
  return [
    {
      name: "Требования.docx",
      bytes: office.buildOfficeDocument({
        kind: "workspace_create_docx",
        path: "Требования.docx",
        title: "Требования поставки",
        sections: [
          {
            heading: "Две позиции",
            text: "Артикул: 00123 | Позиция: Крепёж | Количество: 1 | Ед.: шт\nАртикул: 00124 | Позиция: Набор | Количество: 2 | Ед.: шт"
          }
        ]
      }).buffer
    },
    {
      name: "Предложения.xlsx",
      bytes: office.buildOfficeDocument({
        kind: "workspace_create_xlsx",
        path: "Предложения.xlsx",
        sheets: [
          {
            name: "Предложения",
            rows: [
              [
                "Поставщик",
                "Валюта",
                "Артикул",
                "Количество",
                "Ед.",
                "Цена за ед.",
                "Срок в днях",
                "Дата",
                "Условие"
              ],
              ["Альфа", "RUB", "00123", 1, "шт", "19 700", 4, "01.12.2026", "кроме доставки"],
              ["Альфа", "RUB", "00124", 2, "шт", 300, 4, "01.12.2026", null],
              ["Бета", "RUB", "00123", 1, "уп", 18700, 6, "02.12.2026", null],
              ["Бета", "RUB", "00124", 1, "шт", { formula: "SUM(F2:F2)" }, 6, "02.12.2026", null],
              ["Бета", "RUB", null, 1, "шт", 100, 6, null, null]
            ]
          }
        ]
      }).buffer
    }
  ];
}

test("reviews Office and a PDF from ZIP in Kosmora and recovers the same Work after revocation and reload", async ({
  page,
  request
}) => {
  test.setTimeout(120_000);
  const projectId = randomUUID();
  const project = `/api/v1/projects/${projectId}`;
  expect(
    (
      await request.post("/api/v1/projects/empty", {
        data: { title: "Проверка выбора оригиналов", client_project_id: projectId }
      })
    ).status()
  ).toBe(201);
  expect(
    (
      await request.put(project + "/autonomy-profile", {
        data: { base_level: "A2", expected_version: 1, overrides: [] }
      })
    ).status()
  ).toBe(200);
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const revokedScan = await indexSupplierScan(page, request, projectId);
  await page.goto("/?mode=kosmora");
  await page.getByLabel("Сообщение Kosmora").fill("Сравни требования и предложения из оригиналов.");
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await page.getByRole("button", { name: "Действия с ответом" }).last().click();
  await page.getByRole("button", { name: "Начать новый чат с этого ответа" }).click();
  const origin = page.getByRole("link", { name: "Исходный ответ", exact: true });
  await expect(origin).toBeVisible();
  const originUrl = await origin.getAttribute("href");
  const sourceUrl = page.url();
  const action = page.getByRole("button", { name: "Сравнить документы поставщиков в Koswork" });
  const preview = page.getByRole("region", { name: "Передача в Koswork" });
  const selected = preview.getByRole("list", { name: "Выбранные оригиналы DOCX и XLSX" });
  const picker = preview.getByLabel("Выбрать DOCX и XLSX");
  const pdfList = preview.getByRole("list", { name: "Выбранные PDF из библиотеки" });
  const choosePdf = async (scan: Awaited<ReturnType<typeof indexSupplierScan>>) => {
    await preview.getByRole("button", { name: "Загрузить список PDF" }).click();
    await preview.getByLabel("Выбрать готовый PDF").selectOption(scan.saved.id);
    await expect(pdfList.locator("code")).toHaveText(sha256(scan.pdf));
    await expect(pdfList.locator("time")).toHaveAttribute("datetime", scan.saved.updated_at);
  };
  const submit = preview.getByRole("button", { name: "Создать задачу сравнения" });
  await action.click();
  await preview.getByRole("combobox", { name: "Проект" }).selectOption(projectId);
  await expect(preview).toContainText("Версия материалов проекта 0");
  await picker.setInputFiles({
    name: "Повреждённый.docx",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("broken")
  });
  await submit.click();
  await expect(preview.getByRole("alert")).toContainText("Koswork не смог разобрать оригиналы");
  await expect(selected).toContainText("Повреждённый.docx");

  const files = originals();
  await picker.setInputFiles(
    files.map(({ name, bytes }) => ({ name, buffer: bytes, mimeType: "application/octet-stream" }))
  );
  const hashes = files.map(({ bytes }) => sha256(bytes));
  await expect(selected.locator("code")).toHaveText(hashes);
  await preview.getByRole("button", { name: "Отмена" }).click();
  await action.click();
  await expect(selected.locator("code")).toHaveText(hashes);
  await choosePdf(revokedScan);
  expect((await request.delete(revokedScan.sourceUrl)).status()).toBe(204);
  await submit.click();
  await expect(preview.getByRole("alert")).toContainText("Сверьте доступ или замените источник");
  await expect(pdfList.locator("code")).toHaveText(sha256(revokedScan.pdf));
  await expect(selected.locator("code")).toHaveText(hashes);
  await pdfList.getByRole("button", { name: `Убрать ${revokedScan.saved.name}` }).click();
  const scan = await indexSupplierScan(page, request, projectId);
  await page.goto(sourceUrl);
  await action.click();
  await expect(selected.locator("code")).toHaveText(hashes);
  await choosePdf(scan);
  expect(
    (
      await request.put(project + "/materials", {
        data: { version: 0, instructions: "Проверить срок доставки.", attachments: [] }
      })
    ).status()
  ).toBe(200);
  await submit.click();
  await expect(preview.getByRole("alert")).toContainText("Материалы проекта изменились");
  await expect(preview).toContainText("Проверить срок доставки.");
  await expect(selected.locator("code")).toHaveText(hashes);

  const requests: string[] = [];
  const workIds: string[] = [];
  await page.route("**" + project + "/work/supplier-handoff", async (route) => {
    requests.push(route.request().postData()!);
    const response = await route.fetch();
    expect(response.status(), await response.text()).toBe(201);
    workIds.push(((await response.json()) as ManagerWork).id);
    if (requests.length === 1) await route.abort("connectionreset");
    else await route.fulfill({ response });
  });
  await submit.click();
  await expect(preview.getByRole("alert")).toContainText("Ответ не получен");
  expect((await request.delete(scan.sourceUrl)).status()).toBe(204);
  const sent = JSON.parse(requests[0]!) as Record<string, unknown>;
  const replacement = await request.post(project + "/work/supplier-handoff", {
    data: { ...sent, client_request_id: randomUUID() }
  });
  expect(replacement.status()).toBe(404);
  const changed = await request.post(project + "/work/supplier-handoff", {
    data: {
      ...sent,
      pdf_sources: [
        { file_id: scan.saved.id, version: scan.saved.updated_at, sha256: "0".repeat(64) }
      ]
    }
  });
  expect(changed.status()).toBe(409);
  expect(await changed.json()).toEqual({ error: "IDEMPOTENCY_CONFLICT" });
  await page.reload();
  await action.click();
  await expect(selected.locator("code")).toHaveText(hashes);
  await expect(pdfList.locator("code")).toHaveText(sha256(scan.pdf));
  await submit.click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  expect(workIds).toEqual([workIds[0], workIds[0]]);
  expect(requests).toEqual([requests[0], requests[0]]);
  const workPath = project + "/work/" + workIds[0];
  const work = (await (await request.get(workPath)).json()) as ManagerWork;
  expect(work.materials).toMatchObject({ version: 1, instructions: "Проверить срок доставки." });
  expect(work.supplier_handoff?.documents?.sources.slice(0, 2)).toEqual(
    files.map(({ name, bytes }, index) => ({
      id: `office:${hashes[index]}`,
      name,
      bytes: bytes.length,
      sha256: hashes[index],
      version: `sha256:${hashes[index]}`
    }))
  );
  expect(work.supplier_handoff?.documents?.sources[2]).toMatchObject({
    id: scan.saved.id,
    name: scan.saved.name,
    version: scan.saved.updated_at,
    bytes: scan.pdf.length,
    sha256: sha256(scan.pdf),
    coverage: { pages: 1, indexed_pages: 1 }
  });
  const delivery = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  await delivery.getByText("Происхождение значений", { exact: true }).click();
  await expect(delivery).toContainText("19 700");
  await expect(delivery).toContainText("Конфликт с предложением поставщика «Альфа»");
  const downloaded = page.waitForEvent("download");
  await delivery.getByRole("link", { name: "supplier-comparison.csv", exact: true }).click();
  await (await downloaded).saveAs(test.info().outputPath("comparison-office.csv"));
  await page.getByRole("button", { name: "Принять результат", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Результат принят владельцем" })
  ).toBeVisible();
  const finalWork = (await (await request.get(workPath)).json()) as ManagerWork;
  expect(finalWork.result_accepted_at).toBeTruthy();
  await delivery.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
  const progress = page.getByRole("region", { name: "Поручение из этого сообщения" });
  await expect(progress.locator("[data-work-id]")).toHaveAttribute("data-work-id", work.id);
  await expect(progress).toContainText("Результат принят владельцем");
  await action.click();
  await expect(selected).toHaveCount(0);
  await expect(pdfList).toHaveCount(0);
  await preview.getByRole("button", { name: "Отмена", exact: true }).click();
  expect(await (await request.get(workPath)).json()).toEqual(finalWork);
  await expect(origin).toHaveAttribute("href", originUrl!);
  await origin.click();
  await expect(page).toHaveURL((url) => url.pathname + url.search === originUrl);
  await test.info().attach("office-preview-receipt", {
    body: JSON.stringify(
      {
        work_id: work.id,
        accepted_version: finalWork.version,
        source: work.supplier_handoff,
        materials: work.materials,
        original_answer: originUrl,
        revoked_pdf_id: revokedScan.saved.id
      },
      null,
      2
    ),
    contentType: "application/json"
  });
});

test("preserves a newer Office draft in another tab and isolates it from the next browser owner", async ({
  page,
  context,
  request
}) => {
  test.setTimeout(90_000);
  const projectId = randomUUID();
  const base = "/api/v1/projects/" + projectId;
  expect(
    (
      await request.post("/api/v1/projects/empty", {
        data: { title: "Локальная проверка черновиков", client_project_id: projectId }
      })
    ).status()
  ).toBe(201);
  await context.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const scan = await indexSupplierScan(page, request, projectId);
  const createChat = async (tab: typeof page, text: string) => {
    await tab.goto("/?mode=kosmora");
    await tab.getByLabel("Сообщение Kosmora").fill(text);
    await tab.getByRole("button", { name: "Отправить", exact: true }).click();
    await expect(tab).toHaveURL((url) => Boolean(url.searchParams.get("chat")));
    return tab.url();
  };
  const sourceUrl = await createChat(page, "Сверь приватный комплект владельца А.");
  const open = async (tab: typeof page) => {
    await tab.getByRole("button", { name: "Сравнить документы поставщиков в Koswork" }).click();
    return tab.getByRole("region", { name: "Передача в Koswork" });
  };
  const picker = (form: ReturnType<typeof page.getByRole>) =>
    form.getByLabel("Выбрать DOCX и XLSX");
  const files = originals();
  const first = await open(page);
  await first.getByRole("combobox", { name: "Проект" }).selectOption(projectId);
  await picker(first).setInputFiles(
    files.map(({ name, bytes }) => ({ name, buffer: bytes, mimeType: "application/octet-stream" }))
  );
  await expect(
    first.getByRole("list", { name: "Выбранные оригиналы DOCX и XLSX" }).locator("li")
  ).toHaveCount(2);
  const other = await context.newPage();
  await other.goto(sourceUrl);
  const otherForm = await open(other);
  await expect(otherForm).toContainText("Требования.docx");
  await otherForm.getByRole("combobox", { name: "Проект" }).selectOption(projectId);
  await otherForm.getByRole("button", { name: "Загрузить список PDF" }).click();
  await otherForm.getByLabel("Выбрать готовый PDF").selectOption(scan.saved.id);
  await expect(otherForm.getByRole("list", { name: "Выбранные PDF из библиотеки" })).toContainText(
    sha256(scan.pdf)
  );

  let accepted!: (work: ManagerWork) => void;
  const acceptance = new Promise<ManagerWork>((resolve) => {
    accepted = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**" + base + "/work/supplier-handoff", async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    accepted((await response.json()) as ManagerWork);
    await gate;
    await route.fulfill({ response });
  });
  await first.getByRole("button", { name: "Создать задачу сравнения", exact: true }).click();
  const work = await acceptance;
  const newName = "Новый-комплект-А.xlsx";
  try {
    await picker(otherForm).setInputFiles({
      name: newName,
      buffer: files[1]!.bytes,
      mimeType: "application/octet-stream"
    });
    await expect(otherForm).toContainText(newName);
    await expect(picker(otherForm)).toBeEnabled();
    await page.getByLabel("Сообщение Kosmora").fill("Новый ввод после POST.");
  } finally {
    release();
  }
  await expect(first.getByRole("link", { name: "Открыть принятую задачу" })).toHaveAttribute(
    "href",
    new RegExp("work=" + work.id)
  );
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Новый ввод после POST.");
  await expect(page).toHaveURL(sourceUrl);
  await other.reload();
  const restored = await open(other);
  await expect(restored).toContainText(newName);
  await expect(restored).toContainText(sha256(scan.pdf));

  const originalScope = await (await request.get("/api/v1/ui/composer-draft-scope")).json();
  await other.evaluate((fileId) => {
    sessionStorage.setItem("cosmora:supplier-handoff:legacy-fixture", JSON.stringify({ fileId }));
  }, scan.saved.id);
  await other.setExtraHTTPHeaders({ "x-kosmora-e2e-chat-owner": "b" });
  const bHeaders = { "x-kosmora-e2e-chat-owner": "b" };
  const secondScope = await (
    await other.request.get("/api/v1/ui/composer-draft-scope", { headers: bHeaders })
  ).json();
  expect(secondScope.scope).not.toBe(originalScope.scope);
  expect((await other.request.get(base + "/work/" + work.id, { headers: bHeaders })).status()).toBe(
    404
  );
  await other.goto(sourceUrl);
  await expect(
    other.getByText("Сверь приватный комплект владельца А.", { exact: true })
  ).toHaveCount(0);
  await expect
    .poll(() =>
      other.evaluate(() => sessionStorage.getItem("cosmora:supplier-handoff:legacy-fixture"))
    )
    .toBeNull();

  await other.addInitScript(() => {
    Object.defineProperty(indexedDB, "open", {
      value() {
        throw new DOMException("Storage disabled", "SecurityError");
      }
    });
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("kosmora:supplier-handoff:v2:"))
        throw new DOMException("Storage disabled", "QuotaExceededError");
      return setItem.call(this, key, value);
    };
  });
  await createChat(other, "Собственный комплект владельца Б.");
  const second = await open(other);
  await expect(second).not.toContainText(newName);
  await expect(second).not.toContainText("Новый ввод после POST.");
  await expect(second).not.toContainText(sha256(scan.pdf));
  await expect(second.locator(`a[href*="${scan.saved.id}"]`)).toHaveCount(0);
  await expect(second).toContainText("Черновик оригиналов не удалось прочитать");
  await picker(second).setInputFiles({
    name: "Комплект-Б.xlsx",
    buffer: files[1]!.bytes,
    mimeType: "application/octet-stream"
  });
  await expect(second).toContainText("Комплект-Б.xlsx");
  await expect(second).toContainText("Черновик оригиналов доступен, пока эта форма открыта.");
});
