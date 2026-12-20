import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { indexSupplierScan } from "./supplier-scan-fixture";
import type { GeneralChatMessageAcceptedResponse, SupplierWorkEvidence } from "@cosmora/contracts";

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

async function saveResearchMaterial(request: APIRequestContext, projectId: string) {
  const started = await request.post("/api/v1/research", {
    data: {
      project_id: projectId,
      question: "Какой код указан в архиве лунной станции?",
      synthesize: true,
      client_request_id: randomUUID()
    }
  });
  expect(started.status()).toBe(201);
  const { id } = (await started.json()) as { id: string };
  const path = "/api/v1/research/" + id;
  await expect
    .poll(async () => ((await (await request.get(path)).json()) as { status: string }).status)
    .toBe("completed");
  const markdown = await (await request.get(path + "/export/md")).body();
  const digest = sha256(markdown);
  const preview = await request.post(`/api/v1/projects/${projectId}/materials/artifacts/preview`, {
    data: {
      source: { kind: "research", id, version: 1, sha256: digest },
      selection: { kind: "full" }
    }
  });
  expect(preview.status()).toBe(200);
  const { attachment, attachment_sha256 } = (await preview.json()) as {
    attachment: { name: string; content: string };
    attachment_sha256: string;
  };
  expect(sha256(Buffer.from(attachment.content))).toBe(attachment_sha256);
  expect(attachment.content).toContain("SELENE-047");
  expect(
    (
      await request.put(`/api/v1/projects/${projectId}/materials`, {
        data: { version: 0, instructions: "Приложить справочный отчёт.", attachments: [attachment] }
      })
    ).status()
  ).toBe(200);
  return { id, markdown, digest, attachment, attachment_sha256 };
}

for (const mode of ["office", "pdf", "document-run"]) {
  const withPdf = mode !== "office";
  const withRun = mode === "document-run";
  test(`extracts and checks ${withRun ? "Office and saved document run" : withPdf ? "Office and nested ZIP scan" : "Office"} supplier originals through Work and an invited editor`, async ({
    page,
    browser,
    request
  }, info) => {
    test.setTimeout(100_000);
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
        new URL(response.url()).pathname === "/api/v1/chats" &&
        response.request().method() === "POST"
    );
    await page.getByRole("button", { name: "Отправить", exact: true }).click();
    const chat = (await (await acceptedChat).json()) as GeneralChatMessageAcceptedResponse;
    await page.getByRole("button", { name: "Действия с ответом" }).last().click();
    await expect(
      page.getByRole("button", { name: "Начать новый чат с этого ответа" })
    ).toBeEnabled();
    const sourceUrl = `/?chat=${chat.chat.id}&message=${chat.user_message.id}&mode=kosmora`;
    const scan = withPdf ? await indexSupplierScan(page, request, projectId, withRun) : null;
    const research = withPdf ? await saveResearchMaterial(request, projectId) : null;
    const materialsVersion = research ? 1 : 0;
    let run: { id: string; version: string; sources_sha256: string } | undefined;
    if (scan && withRun) {
      const library = page.getByRole("region", { name: "Библиотека проекта", exact: true });
      await library.getByRole("button", { name: "Выбрать видимые" }).click();
      await library.getByLabel("Вопрос к документам").fill("BIZ-013 сохранённые условия доставки");
      const route = project + "/document-library/answers";
      const started = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === route && response.request().method() === "POST"
      );
      await library.getByRole("button", { name: "Подробный анализ", exact: true }).click();
      const admitted = await started;
      expect(admitted.status(), await admitted.text()).toBe(202);
      const { id: failedId } = (await admitted.json()) as { id: string };
      const retryLabel = { name: "Повторить анализ", exact: true } as const;
      const retryButton = library.getByRole("button", retryLabel);
      await expect(retryButton).toBeEnabled({ timeout: 30_000 });
      const failure = await request.get(route + "/" + failedId);
      expect(await failure.json()).toMatchObject({
        status: "failed",
        error_code: "NO_ANALYZED_CHUNKS",
        coverage: { failed_chunks: 1 }
      });
      const failedExport = await request.get(route + "/" + failedId + "/analysis.ndjson");
      expect(await failedExport.text()).toContain("INVALID_EVIDENCE");
      await writeFile(info.outputPath("document-failed.ndjson"), await failedExport.body());

      const retryPath = route + "/" + failedId + "/retry";
      const secondPage = await page.context().newPage();
      let id = "";
      try {
        await secondPage.goto(`/?project=${projectId}&surface=files`);
        const secondLibrary = secondPage.getByRole("region", {
          name: "Библиотека проекта",
          exact: true
        });
        const secondRetry = secondLibrary.getByRole("button", retryLabel);
        await expect(secondRetry).toBeEnabled();
        const dropped = page.route(
          "**" + retryPath,
          async (intercepted) => {
            const real = await intercepted.fetch();
            expect(real.status()).toBe(202);
            id = ((await real.json()) as { id: string }).id;
            await intercepted.abort("failed");
          },
          { times: 1 }
        );
        await dropped;
        const secondAck = secondPage.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === retryPath && response.request().method() === "POST"
        );
        await Promise.all([retryButton.click(), secondRetry.click()]);
        const received = await secondAck;
        expect(received.status()).toBe(202);
        const secondId = ((await received.json()) as { id: string }).id;
        await expect(library.getByText(/Исход запроса неизвестен/)).toBeVisible();
        expect(id).toBe(secondId);
        await library
          .getByRole("button", { name: "Сверить и повторить анализ", exact: true })
          .click();
        await expect(library.getByText("Ответ сохранён", { exact: true })).toBeVisible();
        const { answers } = (await (await request.get(route)).json()) as {
          answers: { retry_of?: string; id: string }[];
        };
        expect(
          answers.filter((answer) => answer.retry_of === failedId).map((answer) => answer.id)
        ).toEqual([id]);
        await writeFile(
          info.outputPath("document-retry-http.json"),
          JSON.stringify(
            {
              failed: failedId,
              recovered: id,
              tabs: 2,
              original_retry_ack: "lost",
              second_retry_http: 202
            },
            null,
            2
          ) + "\n"
        );
      } finally {
        await secondPage.close();
      }
      let completed:
        { status: string; updated_at: string; coverage: { sources_sha256: string } } | undefined;
      await expect
        .poll(
          async () => {
            completed = (await (await request.get(route + "/" + id)).json()) as typeof completed;
            return completed?.status;
          },
          { timeout: 30_000 }
        )
        .toBe("done");
      run = {
        id,
        version: completed!.updated_at,
        sources_sha256: completed!.coverage.sources_sha256
      };
      const saved = await request.get(route + "/" + id + "/analysis.ndjson");
      expect(saved.status(), await saved.text()).toBe(200);
      await writeFile(info.outputPath("document-run.ndjson"), await saved.body());
    }
    if (scan) await page.goto(sourceUrl);
    const handoff = project + "/work/supplier-handoff";
    const data = {
      client_request_id: randomUUID(),
      chat_id: chat.chat.id,
      message_id: chat.user_message.id,
      attachment_indexes: [],
      materials_version: materialsVersion,
      office_documents: files.map(({ name, bytes }) => ({ name, bytes: bytes.toString("base64") })),
      ...(run
        ? { document_run: run }
        : scan
          ? {
              pdf_sources: [
                { file_id: scan.saved.id, version: scan.saved.updated_at, sha256: sha256(scan.pdf) }
              ]
            }
          : {})
    };
    const broken = await page.request.post(handoff, {
      data: {
        ...data,
        office_documents: [
          { name: "broken.docx", bytes: Buffer.from("broken").toString("base64") },
          data.office_documents[1]
        ]
      }
    });
    expect(broken.status()).toBe(400);
    expect(await broken.json()).toEqual({ error: "INVALID_SUPPLIER_DOCUMENT" });
    if (scan) {
      const stale = await request.post(handoff, {
        data: {
          ...data,
          ...(run
            ? { document_run: { ...run, sources_sha256: "a".repeat(64) } }
            : {
                pdf_sources: [
                  { file_id: scan.saved.id, version: scan.saved.updated_at, sha256: "a".repeat(64) }
                ]
              })
        }
      });
      expect(stale.status()).toBe(409);
      expect(await stale.json()).toEqual({ error: "SUPPLIER_DOCUMENT_STALE" });
    }
    let id: string;
    let retryData = data;
    if (run) {
      const openHandoff = () =>
        page.getByRole("button", { name: "Сравнить документы поставщиков в Koswork" }).click();
      await openHandoff();
      const form = page.getByRole("region", { name: "Передача в Koswork" });
      await form.getByRole("combobox", { name: "Проект", exact: true }).selectOption(projectId);
      await form.getByLabel("Выбрать DOCX и XLSX").setInputFiles(
        files.map(({ name, bytes }) => ({
          name,
          buffer: bytes,
          mimeType: name.endsWith(".docx")
            ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        }))
      );
      await form.getByRole("combobox", { name: "Завершённый анализ" }).selectOption(run.id);
      await expect(
        form.getByRole("list", { name: "Источники сохранённого анализа" })
      ).toContainText(sha256(scan!.pdf));
      await page.reload();
      await openHandoff();
      await expect(form.getByRole("combobox", { name: "Завершённый анализ" })).toHaveValue(run.id);
      const pending = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === handoff && response.request().method() === "POST"
      );
      await form.getByRole("button", { name: "Создать задачу сравнения" }).click();
      const accepted = await pending;
      expect(accepted.status()).toBe(201);
      retryData = accepted.request().postDataJSON() as typeof data;
      await page.waitForURL(
        (url) => url.searchParams.get("mode") === "work" && url.searchParams.has("work")
      );
      id = new URL(page.url()).searchParams.get("work")!;
    } else {
      const accepted = await page.request.post(handoff, { data });
      expect(accepted.status(), await accepted.text()).toBe(201);
      ({ id } = (await accepted.json()) as { id: string });
    }
    expect(await (await request.post(handoff, { data: retryData })).json()).toMatchObject({ id });
    await page.goto(`/?project=${projectId}&view=plan&mode=work&work=${id}`);
    const result = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
    await expect(result.getByText("Выполненные проверки")).toBeVisible();
    await result.getByText("Происхождение значений", { exact: true }).click();
    await expect(result).toContainText("19 700");
    await expect(result).toContainText("кроме доставки");
    await expect(result).toContainText("Формула не пересчитывается");
    await expect(result).toContainText("Нет текстового артикула");
    if (scan) {
      await expect(result).toContainText(`Индексировано страниц 1 из ${scan.saved.pdf_pages}`);
      await expect(result).toContainText(/включая доставку/iu);
      await expect(result).toContainText("Конфликт с предложением поставщика «Альфа»");
    }
    await expect(result.getByRole("link", { name: "Исходное сообщение Kosmora" })).toHaveAttribute(
      "href",
      `${sourceUrl}&work=${id}&work_project=${projectId}`
    );

    const workPath = project + "/work/" + id;
    const usedSources = page.getByRole("region", { name: "Источники запуска" });
    for (const file of files) await expect(usedSources).toContainText(sha256(file.bytes));
    if (scan) await expect(usedSources).toContainText(sha256(scan.pdf));
    if (research) {
      expect(await (await request.get(workPath)).json()).toMatchObject({
        materials: { version: materialsVersion, attachments: [research.attachment] }
      });
      await expect(usedSources).not.toContainText(research.attachment.name);
      await writeFile(info.outputPath("research-report.md"), research.markdown);
      await writeFile(info.outputPath("research-material.txt"), research.attachment.content);
    }
    const receipt = (await (
      await request.get(workPath + "/files/supplier-evidence.json")
    ).json()) as SupplierWorkEvidence;
    expect(receipt.documents?.sources.map(({ name, sha256 }) => ({ name, sha256 }))).toEqual([
      ...files.map(({ name, bytes }) => ({ name, sha256: sha256(bytes) })),
      ...(scan ? [{ name: scan.saved.name, sha256: sha256(scan.pdf) }] : [])
    ]);
    if (run)
      expect(receipt.documents?.analysis).toMatchObject({
        ...run,
        batches: 1,
        analyzed_chunks: scan!.saved.chunks,
        reused_chunks: 0
      });
    if (scan)
      expect(receipt.documents?.sources.at(-1)).toMatchObject({
        id: scan.saved.id,
        version: scan.saved.updated_at,
        coverage: { pages: scan.saved.pdf_pages, indexed_pages: 1, chunks: scan.saved.chunks }
      });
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
    let acceptance: {
      expected_version: number;
      accepted_version: number;
      accepted_at: string;
      actor: string;
    };
    try {
      expect((await member.request.post(members + "/accept")).status()).toBe(200);
      const foreignHandoff = await member.request.post(handoff, {
        data: { ...data, client_request_id: randomUUID() }
      });
      expect(foreignHandoff.status()).toBe(404);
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
      const { version } = (await (await member.request.get(delivery)).json()) as {
        version: number;
      };
      const acceptedResponse = tab.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === delivery + "/accept" &&
          response.request().method() === "POST"
      );
      await shared.getByRole("button", { name: "Принять результат", exact: true }).click();
      expect((await acceptedResponse).status()).toBe(200);
      await expect(shared.getByRole("status")).toContainText("Результат принят");
      const acceptedDelivery = (await (await member.request.get(delivery)).json()) as {
        version: number;
        accepted_at: string;
      };
      const replayed = await member.request.post(delivery + "/accept", {
        data: { expected_version: version }
      });
      expect(replayed.status()).toBe(200);
      expect(await replayed.json()).toEqual({
        version: acceptedDelivery.version,
        accepted_at: acceptedDelivery.accepted_at
      });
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
      expect(acceptedDelivery.accepted_at).toBe(prior.result_accepted_at);
      acceptance = {
        expected_version: version,
        accepted_version: acceptedDelivery.version,
        accepted_at: prior.result_accepted_at,
        actor: prior.result_accepted_by
      };
      expect(
        (
          await request.put(project + "/materials", {
            data: {
              version: materialsVersion,
              instructions: "Сверить новой версией.",
              attachments: []
            }
          })
        ).status()
      ).toBe(200);
      expect(
        (
          await request.post(handoff, {
            data: { ...retryData, materials_version: materialsVersion + 1 }
          })
        ).status()
      ).toBe(409);
      const next = await request.post(handoff, {
        data: { ...data, materials_version: materialsVersion + 1, client_request_id: randomUUID() }
      });
      expect(next.status()).toBe(201);
      expect((await next.json()) as { id: string }).not.toMatchObject({ id });
      expect(await (await request.get(workPath)).json()).toMatchObject({
        result_accepted_by: prior.result_accepted_by,
        result_accepted_at: prior.result_accepted_at
      });
      await tab.reload();
      await expect(shared.getByRole("status")).toContainText("Результат принят");
      if (run) {
        const exclusions = project + "/sources/exclusions";
        const original = scan!.sourceUrl + "/download";
        expect((await request.get(original)).status()).toBe(200);
        const { version } = (await (await request.get(exclusions)).json()) as { version: number };
        const excluded = await request.put(exclusions, {
          data: {
            expected_version: version,
            exclusions: [
              {
                source_kind: "document_file",
                source_id: scan!.saved.id,
                excluded_at: new Date().toISOString(),
                reason: "Синтетический отзыв"
              }
            ]
          }
        });
        expect(excluded.status(), await excluded.text()).toBe(200);
        expect((await request.get(original)).status()).toBe(404);
        await tab.reload();
        await expect(shared).toContainText("недоступен для повторной сверки");
        await expect(
          shared.getByRole("list", { name: "Источники для повторной сверки" })
        ).toContainText("Условие доставки в PDF");
        await expect(shared.getByRole("status")).toContainText("Результат принят");
        expect(await (await member.request.get(csvUrl)).body()).toEqual(csv);
      }
      expect((await request.delete(members + "/" + memberId)).status()).toBe(200);
      expect((await member.request.get(csvUrl)).status()).toBe(404);
      await tab.reload();
      await expect(tab.getByRole("main").getByRole("alert")).toHaveText("Поставка недоступна.");
      expect((await request.get(workPath + "/files/supplier-comparison.csv")).status()).toBe(200);
    } finally {
      await member.close();
    }

    if (scan) {
      if (!run) expect((await request.delete(scan.sourceUrl)).status()).toBe(204);
      const originalAttempt = await request.post(handoff, { data: retryData });
      expect(originalAttempt.status()).toBe(201);
      expect(await originalAttempt.json()).toMatchObject({ id });
      const foreign = await browser.newContext({
        baseURL: new URL(page.url()).origin,
        extraHTTPHeaders: { "x-kosmora-e2e-chat-owner": "b" }
      });
      try {
        expect((await foreign.request.post(handoff, { data: retryData })).status()).toBe(404);
      } finally {
        await foreign.close();
      }
      const revoked = await request.post(handoff, {
        data: { ...data, materials_version: materialsVersion + 1, client_request_id: randomUUID() }
      });
      expect(revoked.status()).toBe(404);
      expect(await revoked.json()).toEqual({ error: "SUPPLIER_DOCUMENT_NOT_FOUND" });
      expect(await (await request.get(workPath + "/files/supplier-evidence.json")).json()).toEqual(
        receipt
      );
      await writeFile(info.outputPath("supplier-scan.pdf"), scan.pdf);
      await writeFile(info.outputPath("nested-supplier-fixture.zip"), scan.zip);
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
          acceptance,
          ...(research
            ? {
                research: {
                  id: research.id,
                  version: 1,
                  export_sha256: research.digest,
                  attachment_sha256: research.attachment_sha256,
                  materials_version: materialsVersion
                }
              }
            : {}),
          ...(scan
            ? {
                scan_id: scan.saved.id,
                scan_pdf_bytes: scan.pdf.length,
                archive_bytes: scan.zip.length,
                scan_pages: scan.saved.pdf_pages,
                indexed_pages: 1,
                indexed_parts: scan.saved.chunks,
                stale_pdf_http: 409,
                revoked_pdf_http: 404
              }
            : {}),
          acceptance_and_replay: [200, 200],
          other_actor_stale_accept: 409,
          revoked_download: 404
        },
        null,
        2
      ) + "\n"
    );
  });
}
