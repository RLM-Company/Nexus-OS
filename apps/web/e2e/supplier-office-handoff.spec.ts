import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type {
  CreateSupplierWorkHandoff,
  GeneralChatMessageAcceptedResponse,
  SupplierWorkEvidence
} from "@cosmora/contracts";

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

test("extracts and checks Office supplier originals through Work and an invited editor", async ({
  page,
  browser,
  request
}, info) => {
  test.setTimeout(60_000);
  const files = originals();
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const projectId = randomUUID();
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Синтетические предложения", client_project_id: projectId }
  });
  expect(created.status()).toBe(201);
  const project = `/api/v1/projects/${projectId}`;
  expect(
    (
      await request.put(project + "/autonomy-profile", {
        data: { base_level: "A2", expected_version: 1, overrides: [] }
      })
    ).status()
  ).toBe(200);
  await page.goto("/?mode=kosmora");
  await page
    .getByRole("textbox", { name: "Сообщение Kosmora" })
    .fill("Проверь исходные документы поставки.");
  const acceptedChat = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/chats" && response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  const chat = (await (await acceptedChat).json()) as GeneralChatMessageAcceptedResponse;
  await expect(page.getByRole("button", { name: "Начать новый чат с этого ответа" })).toBeEnabled();
  const sourceUrl = `/?chat=${chat.chat.id}&message=${chat.user_message.id}&mode=kosmora`;
  const handoff = project + "/work/supplier-handoff";
  const selection = {
    client_request_id: randomUUID(),
    chat_id: chat.chat.id,
    message_id: chat.user_message.id,
    attachment_indexes: [],
    materials_version: 0,
    office_documents: files.map(({ name, bytes }) => ({ name, bytes: bytes.toString("base64") }))
  };
  const broken = await page.request.post(handoff, {
    data: {
      ...selection,
      office_documents: [
        { name: "broken.docx", bytes: Buffer.from("broken").toString("base64") },
        selection.office_documents[1]
      ]
    }
  });
  expect(broken.status()).toBe(400);
  expect(await broken.json()).toEqual({ error: "INVALID_SUPPLIER_DOCUMENT" });
  const submitted: CreateSupplierWorkHandoff[] = [];
  let firstId: string | undefined;
  await page.route("**" + handoff, async (route) => {
    submitted.push(route.request().postDataJSON() as CreateSupplierWorkHandoff);
    if (submitted.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.status(), await response.text()).toBe(201);
    firstId = ((await response.json()) as { id: string }).id;
    await route.abort("connectionreset");
  });

  const chooseOriginals = async () => {
    await page.getByRole("button", { name: "Сравнить DOCX и XLSX в Koswork" }).click();
    const form = page.getByRole("region", { name: "Передача в Koswork" });
    await form.getByRole("combobox", { name: "Проект" }).selectOption(projectId);
    const submit = form.getByRole("button", { name: "Создать задачу сравнения" });
    await expect(submit).toBeDisabled();
    const input = form.getByLabel("Оригиналы DOCX и XLSX");
    await input.setInputFiles({
      name: "wrong.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("fixture")
    });
    await expect(form.getByRole("alert")).toContainText("Выберите до четырёх файлов");
    await expect(submit).toBeDisabled();
    await input.setInputFiles(
      files.map(({ name, bytes }) => ({
        name,
        buffer: bytes,
        mimeType: "application/octet-stream"
      }))
    );
    const originals = form.getByRole("list", { name: "Выбранные оригиналы Office" });
    for (const file of files) {
      await expect(originals).toContainText(file.name);
      await expect(originals).toContainText(sha256(file.bytes));
    }
    return submit;
  };
  const submit = await chooseOriginals();
  expect(submitted).toHaveLength(0);
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("Ответ не получен");
  expect(submitted).toHaveLength(1);
  await page.reload();
  await (await chooseOriginals()).click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  const id = new URL(page.url()).searchParams.get("work")!;
  expect(id).toBe(firstId);
  expect(submitted).toHaveLength(2);
  const data = submitted[0]!;
  expect(submitted[1]).toEqual(data);
  expect(data).toMatchObject({ ...selection, client_request_id: expect.any(String) });
  const result = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  await expect(result.getByText("Выполненные проверки")).toBeVisible();
  await result.getByText("Происхождение значений", { exact: true }).click();
  await expect(result).toContainText("19 700");
  await expect(result).toContainText("кроме доставки");
  await expect(result).toContainText("Формула не пересчитывается");
  await expect(result).toContainText("Нет текстового артикула");
  await expect(result.getByRole("link", { name: "Исходное сообщение Kosmora" })).toHaveAttribute(
    "href",
    `${sourceUrl}&work=${id}&work_project=${projectId}`
  );

  const workPath = project + "/work/" + id;
  const receipt = (await (
    await request.get(workPath + "/files/supplier-evidence.json")
  ).json()) as SupplierWorkEvidence;
  expect(receipt.documents?.sources.map(({ name, sha256 }) => ({ name, sha256 }))).toEqual(
    files.map(({ name, bytes }) => ({ name, sha256: sha256(bytes) }))
  );
  expect(receipt.documents?.fields).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        field: "Артикул",
        value: "00123",
        location: expect.stringMatching(/^paragraph:/),
        status: "confirmed"
      }),
      expect.objectContaining({
        field: "цена за ед.",
        value: "19 700",
        location: expect.stringMatching(/Предложения.*!F2$/),
        status: "confirmed"
      }),
      expect.objectContaining({ field: "цена за ед.", value: "SUM(F2:F2)", status: "review" }),
      expect.objectContaining({ field: "Строка предложения", status: "skipped" })
    ])
  );
  expect(receipt.disputes).toEqual(
    expect.arrayContaining([
      { supplier: "Бета", item_id: "00123", reason: "разные единицы" },
      { supplier: "Бета", item_id: "00124", reason: "недокомплект" },
      { supplier: "Бета", item_id: "00124", reason: "цена не указана" }
    ])
  );

  const csv = await (await request.get(workPath + "/files/supplier-comparison.csv")).body();
  const report = await (await request.get(workPath + "/files/supplier-comparison.md")).body();
  const share = await result
    .getByRole("link", { name: "Ссылка на поставку для участников проекта" })
    .getAttribute("href");
  const memberId = "e2e-chat-owner-b";
  const members = project + "/members";
  expect(
    (
      await request.post(members + "/invite", { data: { account_id: memberId, role: "editor" } })
    ).status()
  ).toBe(200);
  const member = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "b" }
  });
  try {
    expect((await member.request.post(members + "/accept")).status()).toBe(200);
    const tab = await member.newPage();
    await tab.goto(share!);
    const shared = tab.getByRole("region", { name: "Сдача сравнения поставщиков" });
    await shared.getByText("Происхождение значений", { exact: true }).click();
    await expect(shared).toContainText("19 700");
    const csvUrl = (await shared
      .getByRole("link", { name: "supplier-comparison.csv" })
      .getAttribute("href"))!;
    const download = tab.waitForEvent("download");
    await shared.getByRole("link", { name: "supplier-comparison.csv" }).click();
    await (await download).saveAs(info.outputPath("supplier-comparison.csv"));
    const delivery = workPath + "/supplier-delivery";
    const { version } = (await (await member.request.get(delivery)).json()) as { version: number };
    const races = await Promise.all(
      [member.request, member.request].map((client) =>
        client.post(delivery + "/accept", { data: { expected_version: version } })
      )
    );
    expect(races.map((entry) => entry.status())).toEqual([200, 200]);
    const [first, repeated] = await Promise.all(races.map((entry) => entry.json()));
    expect(repeated).toEqual(first);
    const staleOwner = await request.post(delivery + "/accept", {
      data: { expected_version: version }
    });
    expect(staleOwner.status()).toBe(409);
    expect(await staleOwner.json()).toEqual({ error: "STALE_WORK" });
    const prior = (await (await request.get(workPath)).json()) as {
      result_accepted_at: string;
      result_accepted_by: string;
    };
    expect(prior.result_accepted_by).toBe(memberId);
    expect(
      (
        await request.put(project + "/materials", {
          data: { version: 0, instructions: "Сверить новой версией.", attachments: [] }
        })
      ).status()
    ).toBe(200);
    expect(
      (await request.post(handoff, { data: { ...data, materials_version: 1 } })).status()
    ).toBe(409);
    const next = await request.post(handoff, {
      data: { ...data, materials_version: 1, client_request_id: randomUUID() }
    });
    expect(next.status()).toBe(201);
    expect((await next.json()) as { id: string }).not.toMatchObject({ id });
    expect(await (await request.get(workPath)).json()).toMatchObject({
      result_accepted_by: prior.result_accepted_by,
      result_accepted_at: prior.result_accepted_at
    });
    await tab.reload();
    await expect(shared.getByRole("status")).toContainText("Результат принят");
    expect((await request.delete(members + "/" + memberId)).status()).toBe(200);
    expect((await member.request.get(csvUrl)).status()).toBe(404);
    await tab.reload();
    await expect(tab.getByRole("main").getByRole("alert")).toHaveText("Поставка недоступна.");
    expect((await request.get(workPath + "/files/supplier-comparison.csv")).status()).toBe(200);
  } finally {
    await member.close();
  }

  for (const file of files) await writeFile(info.outputPath(file.name), file.bytes);
  await writeFile(info.outputPath("supplier-comparison.md"), report);
  await writeFile(
    info.outputPath("supplier-evidence.json"),
    JSON.stringify(receipt, null, 2) + "\n"
  );
  await writeFile(
    info.outputPath("supplier-office-run.json"),
    JSON.stringify(
      {
        chat_id: chat.chat.id,
        message_id: chat.user_message.id,
        work_id: id,
        project_id: projectId,
        csv_sha256: sha256(csv),
        bytes: csv.length,
        concurrent_accepts: [200, 200],
        other_actor_stale_accept: 409,
        revoked_download: 404
      },
      null,
      2
    ) + "\n"
  );
});
