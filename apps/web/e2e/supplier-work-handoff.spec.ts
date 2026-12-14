import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import type {
  GeneralChatMessageAcceptedResponse,
  ManagerWork,
  WorkArtifactVersion
} from "@cosmora/contracts";
import { zipSync } from "fflate";

test("verifies Office and PDF originals, then accepts manually confirmed BIZ-013 rows", async ({
  page,
  request
}, info) => {
  test.setTimeout(60_000);
  const projectResponse = await request.post("/api/v1/projects/empty", {
    data: { title: "Смешанная закупка", client_project_id: crypto.randomUUID() }
  });
  expect(projectResponse.status()).toBe(201);
  const { project } = (await projectResponse.json()) as { project: { id: string } };
  const base = `/api/v1/projects/${project.id}`;
  const policy = await request.put(base + "/autonomy-profile", {
    data: { base_level: "A2", overrides: [], expected_version: 1 }
  });
  expect(policy.status(), await policy.text()).toBe(200);
  const dir = resolve(process.cwd(), "../../docs/handoff/fixtures/koswork-office");
  const [docx, xlsx, pdf] = await Promise.all(
    ["offer.updated.docx", "offer.updated.xlsx", "render/docx/offer.updated.pdf"].map((name) =>
      readFile(resolve(dir, name))
    )
  );
  const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const inputs = [
    { name: "Реквизиты.docx", bytes: docx! },
    { name: "Расчёт.xlsx", bytes: xlsx! },
    { name: "Условия.pdf", bytes: pdf! }
  ];
  await page.goto(`/?project=${project.id}&surface=files`);
  const library = page.getByRole("region", { name: "Библиотека проекта", exact: true });
  const archive = Buffer.from(
    zipSync(Object.fromEntries(inputs.map(({ name, bytes }) => [name, bytes])))
  );
  await library.locator('input[type="file"]').setInputFiles({
    name: "Смешанная закупка.zip",
    mimeType: "application/zip",
    buffer: archive
  });
  const saved = library.getByRole("group", { name: "Сохранённые документы" });
  await expect(saved.getByRole("checkbox", { name: /^Реквизиты\.docx Готов/ })).toBeVisible();
  await expect(saved.getByRole("checkbox", { name: /^Условия\.pdf Готов/ })).toBeVisible();
  const indexed = (await (await request.get(base + "/document-library")).json()) as {
    files: { id: string; name: string; status: string }[];
  };
  expect(indexed.files.map(({ name, status }) => [name, status]).sort()).toEqual(
    [
      ["Реквизиты.docx", "ready"],
      ["Условия.pdf", "ready"]
    ].sort()
  );
  for (const { id, name } of indexed.files) {
    const original = await request.get(`${base}/document-library/${id}/download`);
    expect(await original.body()).toEqual(inputs.find((input) => input.name === name)?.bytes);
  }
  type OfficeTarget = {
    id: string;
    text?: string;
    cells?: { address: string; text: string; formula: string | null }[];
  };
  const views = await Promise.all(
    inputs.slice(0, 2).map(async ({ name, bytes }) => {
      const response = await request.post("/api/v1/document-workspace/inspect", {
        data: { name, bytes: bytes.toString("base64") }
      });
      expect(response.status(), await response.text()).toBe(200);
      const view = (await response.json()) as {
        sha256: string;
        version: string;
        targets: OfficeTarget[];
      };
      expect(view.sha256).toBe(hash(bytes));
      return view;
    })
  );
  const [document, sheet] = views;
  const terms = document!.targets.find(({ id }) => id === "paragraph:3")?.text;
  expect(terms).toBe("Компания Б — 19 700 ₽; 00123; 07.11.2026; кроме доставки");
  const cells = sheet!.targets.find(({ id }) => id === "sheet:1")?.cells;
  const article = cells?.find(({ address }) => address === "A1")?.text;
  const price = cells?.find(({ address }) => address === "B1");
  expect(article).toBe("00123");
  expect(price).toMatchObject({ text: "19700", formula: null });

  await library.getByLabel("Вопрос к документам").fill("00123");
  await library.getByRole("button", { name: "Найти источники", exact: true }).click();
  await library
    .getByRole("button", { name: "Прикрепить к чату и задать вопрос", exact: true })
    .click();
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "kosmora-library-sources.txt"
  );
  const note = "Сверь реквизиты, цены и сроки по документам закупки.";
  await page.getByLabel("Сообщение Kosmora").fill(note);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  const sentMessage = page.locator(".message.user").getByText(note, { exact: true });
  await expect(sentMessage).toBeVisible();
  await expect(page.getByRole("button", { name: "Сравнить поставщиков в Koswork" })).toHaveCount(0);
  // These rows record the actor's explicit confirmation. They are the BIZ-013 input.
  // The downloaded office originals and cell locations are evidence for the test.
  const quantity = 1;
  const unit = "комплект";
  const termsPrice = Number(price!.text);
  const input = JSON.stringify({
    requirements: [{ itemId: article, label: "Комплект", quantity, unit }],
    offers: [
      {
        supplier: "Компания Б",
        currency: "RUB",
        lines: [{ itemId: article, quantity, unit, unitPrice: termsPrice }]
      },
      {
        supplier: "Подтверждённое контрольное предложение",
        currency: "RUB",
        lines: [{ itemId: article, quantity, unit, unitPrice: 22000 }]
      }
    ]
  });
  await page.getByLabel("Сообщение Kosmora").fill(input);
  const send = page.getByRole("button", { name: "Отправить", exact: true });
  await expect(send).toBeEnabled();
  await send.click();
  const handoff = page.getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true });
  await expect(handoff).toHaveCount(1);
  await handoff.click();
  const preview = page.getByRole("region", { name: "Передача в Koswork" });
  await preview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
  await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  const workId = new URL(page.url()).searchParams.get("work")!;
  const workPath = base + "/work/" + workId;
  const delivery = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  await expect(
    delivery.getByRole("link", { name: "supplier-comparison.csv", exact: true })
  ).toBeVisible();
  const csv = await request.get(workPath + "/files/supplier-comparison.csv");
  expect(csv.status()).toBe(200);
  const bytes = await csv.body();
  expect(bytes.toString()).toContain("19700");
  expect(bytes.toString()).toContain("00123");
  await writeFile(info.outputPath("confirmed-office-comparison.csv"), bytes);

  const getWork = async () => (await (await request.get(workPath)).json()) as ManagerWork;
  const completed = await getWork();
  expect(completed.request.goal).toBe(input);
  expect(completed.supplier_handoff?.message).toBe(input);
  let acceptancePosts = 0;
  let acceptanceStatus: number | null = null;
  await page.route("**" + workPath + "/result/accept", async (route) => {
    acceptancePosts++;
    expect(route.request().method()).toBe("POST");
    expect(route.request().postDataJSON()).toEqual({ expected_version: completed.version });
    const accepted = await route.fetch({ maxRetries: 0 });
    acceptanceStatus = accepted.status();
    expect(acceptanceStatus).toBe(200);
    await route.abort("failed");
  });
  const acceptButton = page.getByRole("button", { name: "Принять результат", exact: true });
  await expect(acceptButton).toBeEnabled();
  await acceptButton.click();
  await expect.poll(() => acceptanceStatus).toBe(200);
  const acceptance = page.getByRole("status").filter({ hasText: /Результат принят владельцем/ });
  await expect(acceptance).toBeVisible();
  expect(acceptancePosts).toBe(1);
  const replay = await request.post(workPath + "/result/accept", {
    data: { expected_version: completed.version }
  });
  expect(replay.status()).toBe(200);
  const accepted = await getWork();
  expect(await replay.json()).toEqual(accepted);
  expect(accepted).toMatchObject({
    result_accepted_from_version: completed.version,
    result_accepted_at: expect.any(String),
    result_accepted_by: "local-owner"
  });
  expect(
    accepted.events.filter((event) => event.message === "Результат принят владельцем")
  ).toHaveLength(1);
  await page.reload();
  await expect(acceptance).toBeVisible();
  expect(acceptancePosts).toBe(1);
  await page.unroute("**" + workPath + "/result/accept");
  expect(await (await request.get(workPath + "/files/supplier-comparison.csv")).body()).toEqual(
    bytes
  );

  await writeFile(
    info.outputPath("mixed-entry-evidence.json"),
    JSON.stringify(
      {
        archive_sha256: hash(archive),
        originals: inputs.map(({ name, bytes }) => ({
          name,
          bytes: bytes.length,
          sha256: hash(bytes)
        })),
        indexed: indexed.files,
        office_fields: {
          article: {
            version: sheet!.version,
            sha256: sheet!.sha256,
            locator: "sheet:1/A1",
            value: article
          },
          price: {
            version: sheet!.version,
            sha256: sheet!.sha256,
            locator: "sheet:1/B1",
            value: termsPrice
          },
          terms: {
            version: document!.version,
            sha256: document!.sha256,
            locator: "paragraph:3",
            value: terms
          }
        },
        note,
        direct_supplier_handoff_available: false,
        confirmed_input_sha256: hash(Buffer.from(input)),
        work_id: workId,
        csv_sha256: hash(bytes),
        result_accepted_from_version: accepted.result_accepted_from_version,
        accepted_at: accepted.result_accepted_at
      },
      null,
      2
    ) + "\n"
  );
});

test("hands off a chat message and reopens the verified, accepted supplier comparison", async ({
  browser,
  page,
  request
}, info) => {
  test.setTimeout(60000);
  const projectTitle = "Закупка " + crypto.randomUUID();
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: projectTitle, client_project_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  const base = "/api/v1/projects/" + project.id;
  const instructions = "Срок указывать отдельно, доплаты проверить.";
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 0, instructions, attachments: [] }
      })
    ).status()
  ).toBe(200);
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);

  const requirement = { itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" };
  const spec = JSON.stringify({ requirements: [requirement] });
  const offer = (supplier: string, quantity: number, unitPrice: number) => ({
    supplier,
    currency: "RUB",
    deliveryDays: 4,
    additionalCosts: [],
    lines: [{ itemId: requirement.itemId, quantity, unit: "шт", unitPrice }]
  });
  const offers = JSON.stringify({ offers: [offer("Альфа", 10, 1970), offer("Бета", 8, 1800)] });
  const question = "Сверь предложения поставщиков и выдели расхождения.";
  await page.goto("/?mode=kosmora");
  const editor = page.getByLabel("Сообщение Kosmora");
  await expect(editor).toBeEnabled();
  await editor.fill(question);
  await page.getByLabel("Текстовые файлы и код").setInputFiles([
    { name: "requirements.json", mimeType: "application/json", buffer: Buffer.from(spec) },
    { name: "offers.json", mimeType: "application/json", buffer: Buffer.from(offers) },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Не переносить в расчёт.") }
  ]);
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "offers.json"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();

  await page.getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true }).click();
  const preview = page.getByRole("region", { name: "Передача в Koswork" });
  await preview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
  await expect(preview.getByText(question, { exact: true })).toBeVisible();
  await expect(preview.getByRole("checkbox", { name: "requirements.json" })).toBeChecked();
  await expect(preview.getByRole("checkbox", { name: "offers.json" })).toBeChecked();
  await expect(preview.getByText(/Вложения вне расчёта.*notes.txt/)).toBeVisible();
  await expect(preview.getByText(instructions, { exact: true })).toBeVisible();

  const updatedInstructions = instructions + " Уточнить количество крепежа.";
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 1, instructions: updatedInstructions, attachments: [] }
      })
    ).status()
  ).toBe(200);
  await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();
  await expect(preview.getByRole("alert")).toContainText("Материалы проекта изменились.");
  await expect(preview.getByText(updatedInstructions, { exact: true })).toBeVisible();
  await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();

  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  const permalink = page.url();
  const workId = new URL(permalink).searchParams.get("work")!;
  const workUrl = base + "/work/" + workId;
  const section = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
  await expect(section).toContainText("Выполненные проверки");
  const sources = section.getByRole("region", { name: "Источники запуска" });
  await expect(sources).toContainText("requirements.json");
  await expect(sources).toContainText("offers.json");
  await expect(sources).not.toContainText("notes.txt");
  await expect(section).toContainText("К этому результату правила не применялись.");
  await expect(section).toContainText("Бета · 00123 · недокомплект");
  await expect(section).toContainText(createHash("sha256").update(spec).digest("hex"));
  await expect(section).toContainText(createHash("sha256").update(offers).digest("hex"));
  await expect(section).not.toContainText("notes.txt");
  const original = await section
    .getByRole("link", { name: "Исходное сообщение Kosmora" })
    .getAttribute("href");
  expect(original).toMatch(/[?&]message=[^&]+/);
  await section.getByText("Сообщение и инструкции на момент запуска").click();
  await expect(section).toContainText(updatedInstructions);

  const downloadEvent = page.waitForEvent("download");
  await section.getByRole("link", { name: "supplier-comparison.csv", exact: true }).click();
  const downloaded = await downloadEvent;
  expect(downloaded.suggestedFilename()).toBe("supplier-comparison.csv");
  const bytes = await readFile((await downloaded.path())!);
  expect(bytes.toString()).toContain("19700");
  expect(bytes.toString()).toContain("00123");
  const evidence = await request.get(workUrl + "/files/supplier-evidence.json");
  expect(evidence.status()).toBe(200);
  expect(await evidence.json()).toMatchObject({
    format: "kosmora.supplier-comparison-evidence.v1",
    disputes: [{ supplier: "Бета", item_id: "00123", reason: "недокомплект" }]
  });
  const runtime = (await (await request.get(workUrl + "/runtime")).json()) as {
    version: number;
    artifacts: WorkArtifactVersion[];
  };
  const artifact = runtime.artifacts.find((file) => file.name === "supplier-comparison.csv");
  expect(artifact).toMatchObject({
    version: 1,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
    published: true
  });
  const acceptUrl = workUrl + "/result/accept";
  const sharedUrl = await section
    .getByRole("link", { name: "Ссылка на поставку для участников проекта" })
    .getAttribute("href");
  expect(sharedUrl).toBe(`/work-delivery/${project.id}/${workId}`);
  const conflict = await request.post(acceptUrl, {
    data: { expected_version: runtime.version - 1 }
  });
  expect(conflict.status()).toBe(409);
  expect(await conflict.json()).toEqual({ error: "STALE_WORK" });
  await page.getByRole("button", { name: "Принять результат", exact: true }).click();
  const acceptance = page.getByRole("status").filter({ hasText: /Результат принят владельцем/ });
  await expect(acceptance).toBeVisible();
  const receipt = await acceptance.textContent();
  await page.reload();
  await expect(page).toHaveURL(permalink);
  await expect(acceptance).toHaveText(receipt!);
  const accepted = (await (await request.get(workUrl)).json()) as ManagerWork;
  expect(accepted).toMatchObject({
    version: runtime.version + 1,
    result_accepted_by: "local-owner",
    result_accepted_at: expect.any(String),
    supplier_handoff: { materials_version: 2 }
  });
  await expect(section).toContainText("Бета · 00123 · недокомплект");
  const sameBytes = await request.get(workUrl + "/files/supplier-comparison.csv");
  expect(await sameBytes.body()).toEqual(bytes);

  const rules = section
    .locator("details")
    .filter({ has: page.getByText("Правила следующих сравнений", { exact: true }) });
  await rules.locator("summary").click();
  await rules
    .getByLabel("Исправление для следующей задачи")
    .fill("Всегда показывай доставку отдельной строкой");
  await rules.getByRole("button", { name: "Предложить правило" }).click();
  await expect(rules.locator("blockquote")).toContainText(
    "Всегда показывай доставку отдельной строкой"
  );
  await rules.getByRole("button", { name: "Подтвердить правило" }).click();
  await expect(rules).toContainText("Доставка отдельной строкой · версия 1 · включено");

  const nextTab = await page.context().newPage();
  try {
    await nextTab.goto(new URL(original!, permalink).toString());
    await nextTab
      .getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true })
      .click();
    const nextPreview = nextTab.getByRole("region", { name: "Передача в Koswork" });
    await nextPreview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
    await nextPreview
      .getByRole("button", { name: "Начать новое сравнение с этим комплектом" })
      .click();
    const nextResult = nextTab.getByRole("region", { name: "Сдача сравнения поставщиков" });
    await expect(nextResult).toContainText("Применённые правила");
    await expect(nextResult).toContainText("Доставка отдельной строкой · версия 1");
    const newReport = nextResult.getByRole("link", {
      name: "supplier-comparison.csv",
      exact: true
    });
    const newCsv = await request.get((await newReport.getAttribute("href"))!);
    expect(await newCsv.text()).toContain("Доставка,Альфа,RUB,4");
    expect(bytes.toString()).not.toContain("Доставка,Альфа,RUB,4");
    const activeEvidenceLink = nextResult.getByRole("link", {
      name: "supplier-evidence.json",
      exact: true
    });
    const activeEvidence = await request.get((await activeEvidenceLink.getAttribute("href"))!);
    expect(await activeEvidence.json()).toMatchObject({
      applied_rule_versions: [{ version: 1, effect: "delivery_separate_line" }]
    });
    await writeFile(info.outputPath("supplier-rule-active.csv"), await newCsv.body());
    await writeFile(info.outputPath("supplier-rule-active.json"), await activeEvidence.body());
    expect(
      await nextTab.getByRole("link", { name: "Постоянная ссылка на задачу" }).getAttribute("href")
    ).not.toContain(workId);
    expect(await (await request.get(workUrl + "/files/supplier-comparison.csv")).body()).toEqual(
      bytes
    );
    const nextRules = nextResult.locator("details").filter({
      has: nextTab.getByText("Правила следующих сравнений", { exact: true })
    });
    await nextRules.locator("summary").click();
    await nextRules.getByRole("button", { name: "Отключить правило" }).click();
    await expect(nextRules).toContainText("Доставка отдельной строкой · версия 2 · отключено");
    await nextTab.goto(new URL(original!, permalink).toString());
    await nextTab.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
    await nextPreview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
    await nextPreview
      .getByRole("button", { name: "Начать новое сравнение с этим комплектом" })
      .click();
    await expect(nextResult).toContainText("К этому результату правила не применялись.");
    expect(await (await request.get((await newReport.getAttribute("href"))!)).body()).toEqual(
      bytes
    );
    const disabledEvidence = await request.get((await activeEvidenceLink.getAttribute("href"))!);
    expect(await disabledEvidence.json()).toMatchObject({ applied_rule_versions: [] });
    await writeFile(info.outputPath("supplier-rule-disabled.json"), await disabledEvidence.body());
  } finally {
    await nextTab.close();
  }

  const independentTab = await browser.newPage();
  try {
    await independentTab.goto(new URL(sharedUrl!, permalink).toString());
    const shared = independentTab.getByRole("region", { name: "Сдача сравнения поставщиков" });
    await expect(shared).toContainText("Выполненные проверки");
    await expect(shared).toContainText("версия материалов 2");
    await expect(shared).toContainText(artifact!.sha256);
    await expect(shared.getByRole("status")).toContainText("Результат принят");
    await expect(shared.getByRole("link", { name: "Исходное сообщение Kosmora" })).toHaveCount(0);
    const sharedDownload = await shared
      .getByRole("link", { name: "supplier-comparison.csv" })
      .getAttribute("href");
    expect(await (await request.get(sharedDownload!)).body()).toEqual(bytes);
    await independentTab.reload();
    await expect(shared.getByRole("status")).toContainText("Результат принят");
    await independentTab.goto(permalink);
    await expect(
      independentTab.getByRole("status").filter({ hasText: /Результат принят владельцем/ })
    ).toHaveText(receipt!);
    await independentTab.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
    const sourceId = new URL(original!, permalink).searchParams.get("message");
    await expect(independentTab.locator("#chat-message-" + sourceId)).toBeFocused();
    await expect(independentTab.locator("#chat-message-" + sourceId)).toContainText(question);
  } finally {
    await independentTab.close();
  }
  await downloaded.saveAs(info.outputPath("supplier-comparison.csv"));
  await writeFile(info.outputPath("supplier-evidence.json"), await evidence.body());
  await writeFile(
    info.outputPath("supplier-acceptance.json"),
    JSON.stringify(
      {
        work_id: workId,
        source_url: original,
        task_url: new URL(permalink).pathname + new URL(permalink).search,
        delivery_url: sharedUrl,
        materials_version: accepted.supplier_handoff?.materials_version,
        work_version_at_review: runtime.version,
        work_version_after_acceptance: accepted.version,
        accepted_at: accepted.result_accepted_at,
        accepted_by: accepted.result_accepted_by,
        rejected_stale_version: runtime.version - 1,
        artifact
      },
      null,
      2
    ) + "\n"
  );
  for (const name of [
    "supplier-comparison.csv",
    "supplier-evidence.json",
    "supplier-acceptance.json",
    "supplier-rule-active.csv",
    "supplier-rule-active.json",
    "supplier-rule-disabled.json"
  ]) {
    await info.attach(name, {
      path: info.outputPath(name),
      contentType: name.endsWith(".csv") ? "text/csv" : "application/json"
    });
  }
});

test("reviewing a rejected new-project handoff reuses the project and reloads its materials", async ({
  page,
  request
}) => {
  await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  await page.goto("/?mode=kosmora");
  await page.getByRole("textbox", { name: "Сообщение Kosmora" }).fill(
    JSON.stringify({
      requirements: [{ itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" }]
    })
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();

  let projectId: string | undefined;
  const versions: number[] = [];
  await page.route("**/api/v1/projects/*/work/supplier-handoff", async (route) => {
    const path = new URL(route.request().url()).pathname.split("/");
    const destination = path[4]!;
    const body = route.request().postDataJSON() as { materials_version: number };
    versions.push(body.materials_version);
    if (!projectId) {
      projectId = destination;
      const changed = await request.put(`/api/v1/projects/${destination}/materials`, {
        data: { version: 0, instructions: "Уточнённая инструкция проекта.", attachments: [] }
      });
      expect(changed.status()).toBe(200);
    }
    expect(destination).toBe(projectId);
    await route.continue();
  });
  await page.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
  const handoff = page.getByRole("region", { name: "Передача в Koswork" });
  const create = handoff.getByRole("button", { name: "Создать задачу сравнения" });
  await create.click();
  await expect(handoff.getByRole("alert")).toContainText("Материалы проекта изменились.");
  await expect(handoff.getByText("Уточнённая инструкция проекта.")).toBeVisible();
  await expect(handoff.getByRole("combobox", { name: "Проект" })).toHaveValue(projectId!);
  await create.click();
  await expect(page).toHaveURL(/[?&]work=[^&]+/);
  expect(versions).toEqual([0, 1]);
  const workId = new URL(page.url()).searchParams.get("work");
  const accepted = await request.get(`/api/v1/projects/${projectId}/work/${workId}`);
  expect(accepted.status()).toBe(200);
  expect(await accepted.json()).toMatchObject({
    supplier_handoff: { materials_version: 1 },
    materials: { version: 1, instructions: "Уточнённая инструкция проекта." }
  });
});

for (const cancelAtPermission of [false, true]) {
  test(
    cancelAtPermission
      ? "reviews inputs, restores a mandatory answer, reconnects and cancels the same Work"
      : "resumes an incomplete comparison in the same task after reload and a lost answer response",
    async ({ page, request }) => {
      test.setTimeout(60000);
      const created = await request.post("/api/v1/projects/empty", {
        data: { title: "Уточнение " + crypto.randomUUID(), client_project_id: crypto.randomUUID() }
      });
      expect(created.status()).toBe(201);
      const { project } = (await created.json()) as { project: { id: string } };
      const base = "/api/v1/projects/" + project.id;
      expect(
        (
          await request.put(base + "/autonomy-profile", {
            data: {
              base_level: cancelAtPermission ? "A1" : "A2",
              overrides: [],
              expected_version: 1
            }
          })
        ).status()
      ).toBe(200);
      const requirement = { itemId: "00123", label: "Крепёж", quantity: 10, unit: "шт" };
      const offer = (supplier: string, unitPrice: number) => ({
        supplier,
        currency: "RUB",
        deliveryDays: 4,
        additionalCosts: [],
        lines: [{ itemId: requirement.itemId, quantity: 10, unit: "шт", unitPrice }]
      });
      const initial = JSON.stringify({
        requirements: [requirement],
        offers: [offer("Альфа", 1970)]
      });
      const answer = JSON.stringify({ offers: [offer("Бета", 1800)] });
      await page.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
      await page.goto("/?mode=kosmora");
      const composer = page.getByLabel("Сообщение Kosmora");
      await expect(composer).toBeEnabled();
      await composer.fill("Сверь спецификацию и предложение.");
      await page.getByLabel("Текстовые файлы и код").setInputFiles([
        {
          name: "requirements.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify({ requirements: [requirement] }))
        },
        {
          name: "offers.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify({ offers: [offer("Альфа", 1970)] }))
        }
      ]);
      const attachments = page.getByRole("list", { name: "Прикреплённые файлы" });
      await expect(attachments).toContainText("requirements.json");
      await expect(attachments).toContainText("offers.json");
      await page.getByRole("button", { name: "Отправить", exact: true }).click();
      await page.getByRole("button", { name: "Сравнить поставщиков в Koswork" }).click();
      const preview = page.getByRole("region", { name: "Передача в Koswork" });
      await preview.getByRole("combobox", { name: "Проект" }).selectOption(project.id);
      await expect(
        preview.getByRole("list", { name: "Выбранные вложения сообщения" }).locator("code")
      ).toHaveCount(2);
      await preview.getByRole("button", { name: "Создать задачу сравнения" }).click();

      if (cancelAtPermission)
        await page.getByRole("button", { name: "Подтвердить план", exact: true }).click();
      const clarification = page.getByRole("form", { name: "Уточнение сравнения поставщиков" });
      await expect(clarification).toContainText("дополнительное предложение");
      const permalink = page.url();
      const workId = new URL(permalink).searchParams.get("work");
      expect(workId).toBeTruthy();
      const workUrl = base + "/work/" + workId;
      const before = await (await request.get(workUrl)).json();
      expect(before.status).toBe("blocked");
      expect((await request.get(workUrl + "/files/supplier-comparison.csv")).status()).toBe(404);
      const editor = clarification.getByLabel("Недостающие данные JSON");
      await editor.fill('{"offers":[]}');
      await page.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
      const status = page.getByRole("region", { name: "Поручение из этого сообщения" });
      await expect(status.locator("[data-work-id]")).toHaveAttribute("data-work-id", workId!);
      await expect(status).toContainText("Нужно уточнение");
      await expect(status).toContainText("дополнительное предложение");
      await page.reload();
      await status.getByRole("link", { name: "Ответить в Koswork" }).click();
      await expect(clarification).toBeVisible();
      await expect(page).toHaveURL(permalink);
      await expect(editor).toHaveValue('{"offers":[]}');
      const submit = clarification.getByRole("button", { name: "Продолжить сравнение" });
      await submit.click();
      await expect(
        page.getByText("Добавьте недостающие данные в JSON.", { exact: false })
      ).toBeVisible();
      await expect(editor).toHaveValue('{"offers":[]}');
      const stale = await request.post(workUrl + "/supplier-answer", {
        data: { expected_version: before.version + 1, answer }
      });
      expect(stale.status()).toBe(409);
      expect(await stale.json()).toEqual({ error: "STALE_EXECUTION" });

      let posts = 0;
      let responseStatus = 0;
      await page.route("**/supplier-answer", async (route) => {
        posts++;
        responseStatus = (await route.fetch()).status();
        await route.abort();
      });
      await editor.fill(answer);
      await submit.click();
      const section = page.getByRole("region", { name: "Сдача сравнения поставщиков" });
      if (cancelAtPermission) {
        await expect(
          page.getByText("Профиль проекта запрещает сохранение файлов.", { exact: true })
        ).toBeVisible();
        const afterAnswer = (await (await request.get(workUrl)).json()) as ManagerWork;
        expect(afterAnswer).toMatchObject({
          id: workId,
          status: "blocked",
          stage: "publish",
          error_code: "DENIED",
          supplier_clarification: { question: before.supplier_clarification.question, answer }
        });
        expect(
          afterAnswer.draft?.files.some((file) => file.name === "supplier-comparison.csv")
        ).toBe(true);
        await page.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
        await expect(status.locator("[data-work-version]")).toHaveAttribute(
          "data-work-version",
          String(afterAnswer.version)
        );
        const drop = async (route: import("@playwright/test").Route) =>
          route.abort("connectionreset");
        await page.route("**" + workUrl, drop);
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await expect(status.getByRole("alert")).toContainText("Связь прервана");
        await page.unroute("**" + workUrl, drop);
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        await expect(status.getByRole("alert")).toHaveCount(0);
        await status.getByRole("link", { name: "Открыть задачу в Koswork" }).click();
        await page.getByRole("button", { name: "Остановить задачу", exact: true }).click();
        await expect(page.getByRole("status").filter({ hasText: /^Отменено$/ })).toBeVisible();
        const cancelled = (await (await request.get(workUrl)).json()) as ManagerWork;
        expect(cancelled).toMatchObject({
          id: workId,
          status: "cancelled",
          draft: afterAnswer.draft
        });
        expect(
          cancelled.events.filter((event) => event.message === "Уточнение владельца принято")
        ).toHaveLength(1);
        expect((await request.get(workUrl + "/files/supplier-comparison.csv")).status()).toBe(404);
        expect(posts).toBe(1);
        expect(responseStatus).toBe(200);
        await page.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
        await expect(status).toContainText("Задача отменена");
        await test.info().attach("mandatory-answer-cancel-proof", {
          body: JSON.stringify(
            {
              work_id: workId,
              chat_id: before.supplier_handoff.chat_id,
              message_id: before.supplier_handoff.message_id,
              materials_version: before.supplier_handoff.materials_version,
              version_at_question: before.version,
              version_at_permission: afterAnswer.version,
              cancelled_version: cancelled.version,
              answer_posts: posts
            },
            null,
            2
          ),
          contentType: "application/json"
        });
        return;
      }
      await expect(section.getByRole("link", { name: "supplier-comparison.csv" })).toBeVisible();
      expect(posts).toBe(1);
      expect(responseStatus).toBe(200);

      const final = await (await request.get(workUrl)).json();
      expect(final).toMatchObject({
        id: workId,
        request: { goal: initial },
        supplier_handoff: before.supplier_handoff,
        supplier_clarification: { question: before.supplier_clarification.question, answer }
      });
      const input = await (await request.get(workUrl + "/files/supplier-input.json")).json();
      expect(input).toEqual({
        requirements: [requirement],
        offers: [offer("Альфа", 1970), offer("Бета", 1800)]
      });
      const duplicate = await request.post(workUrl + "/supplier-answer", {
        data: { expected_version: before.version, answer }
      });
      expect((await duplicate.json()).version).toBe(final.version);
      await expect(page).toHaveURL(permalink);
      await expect(section).toContainText("Уточнение владельца");
      await test.info().attach("clarification-proof", {
        body: JSON.stringify(
          {
            work_id: workId,
            message_id: before.supplier_handoff.message_id,
            chat_id: before.supplier_handoff.chat_id,
            input_version: before.supplier_handoff.materials_version,
            version_at_question: before.version,
            final_version: final.version,
            posts
          },
          null,
          2
        ),
        contentType: "application/json"
      });
    }
  );
}

test("keeps two handoff links isolated and rejects a late snapshot after cancellation", async ({
  page,
  request,
  context
}) => {
  test.setTimeout(60_000);
  await context.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const project = crypto.randomUUID();
  expect(
    (
      await request.post("/api/v1/projects/empty", {
        data: { title: "Приёмка двух поручений", client_project_id: project }
      })
    ).status()
  ).toBe(201);
  const base = "/api/v1/projects/" + project;
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  const start = async (label: string) => {
    const chat = await request.post("/api/v1/chats", {
      data: {
        client_message_id: crypto.randomUUID(),
        initial_message: JSON.stringify({
          requirements: [{ itemId: label, label, quantity: 1, unit: "шт" }],
          offers: []
        })
      }
    });
    expect(chat.status()).toBe(201);
    const accepted = (await chat.json()) as { chat: { id: string }; user_message: { id: string } };
    const created = await request.post(base + "/work/supplier-handoff", {
      data: {
        client_request_id: crypto.randomUUID(),
        chat_id: accepted.chat.id,
        message_id: accepted.user_message.id,
        attachment_indexes: [],
        materials_version: 0
      }
    });
    expect(created.status()).toBe(201);
    const work = (await created.json()) as ManagerWork;
    const chatUrl =
      "/?" +
      new URLSearchParams({
        chat: accepted.chat.id,
        message: accepted.user_message.id,
        mode: "kosmora",
        work: work.id,
        work_project: project
      }).toString();
    return { work, chatUrl, path: base + "/work/" + work.id };
  };
  const first = await start("FIRST-00123");
  const second = await start("SECOND-00124");
  const other = await context.newPage();
  const firstPanel = page.getByRole("region", { name: "Поручение из этого сообщения" });
  const secondPanel = other.getByRole("region", { name: "Поручение из этого сообщения" });
  await page.goto(first.chatUrl);
  await expect(firstPanel).toContainText("Нужно уточнение");
  await other.goto(second.chatUrl);
  await expect(secondPanel).toContainText("Нужно уточнение");
  await expect(secondPanel.locator("[data-work-id]")).toHaveAttribute(
    "data-work-id",
    second.work.id
  );

  const old = (await (await request.get(first.path)).json()) as ManagerWork;
  let mode: "offline" | "late" | "normal" = "offline";
  let lateReads = 0;
  await page.route("**" + first.path, async (route) => {
    if (mode === "offline") await route.abort("connectionreset");
    else if (mode === "late") {
      lateReads++;
      await route.fulfill({ json: old });
    } else await route.continue();
  });
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(firstPanel.getByRole("alert")).toContainText("Связь прервана");
  const control = await firstPanel
    .getByRole("link", { name: "Ответить в Koswork" })
    .getAttribute("href");
  await other.goto(control!);
  const stopped = other.waitForResponse(
    (response) => new URL(response.url()).pathname === first.path + "/control"
  );
  await other.getByRole("button", { name: "Остановить задачу", exact: true }).click();
  const stoppedResponse = await stopped;
  expect(stoppedResponse.status()).toBe(200);
  const cancelled = (await stoppedResponse.json()) as ManagerWork;

  mode = "normal";
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(firstPanel.locator("[data-work-id]")).toContainText("Задача отменена");
  await expect(firstPanel.locator("[data-work-id]")).toHaveAttribute(
    "data-work-version",
    String(cancelled.version)
  );
  mode = "late";
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect.poll(() => lateReads).toBeGreaterThan(0);
  await expect(firstPanel.locator("[data-work-id]")).toContainText("Задача отменена");
  await expect(firstPanel.locator("[data-work-id]")).toHaveAttribute(
    "data-work-version",
    String(cancelled.version)
  );
  await expect(firstPanel).not.toContainText("Результат готов");

  mode = "normal";
  await page.reload();
  await expect(firstPanel).toContainText("Задача отменена");
  await other.bringToFront();
  const wrong = new URL(first.chatUrl, page.url());
  wrong.searchParams.set("work", second.work.id);
  await other.goto(wrong.toString());
  await expect(secondPanel).toContainText("Поручение по этой ссылке недоступно");
  await expect(secondPanel.locator("[data-work-id]")).toHaveCount(0);
  await other.goto(second.chatUrl);
  await expect(secondPanel).toContainText("Нужно уточнение");
  await expect(secondPanel.locator("[data-work-id]")).toHaveAttribute(
    "data-work-id",
    second.work.id
  );
  await test.info().attach("cancel-reconnect-proof", {
    body: JSON.stringify(
      {
        cancelled_work_id: first.work.id,
        other_work_id: second.work.id,
        stale_version: old.version,
        cancelled_version: cancelled.version,
        late_reads: lateReads
      },
      null,
      2
    ),
    contentType: "application/json"
  });
  await other.close();
});

test("recovers one confirmed handoff across two tabs after an accepted response is lost", async ({
  page,
  request,
  context
}, info) => {
  test.setTimeout(90_000);
  await context.addInitScript(() => localStorage.setItem("kosmora:profile-onboarding.v1", "done"));
  const projectId = crypto.randomUUID();
  const base = "/api/v1/projects/" + projectId;
  expect(
    (
      await request.post("/api/v1/projects/empty", {
        data: { title: "Две вкладки · сверка поставки", client_project_id: projectId }
      })
    ).status()
  ).toBe(201);
  expect(
    (
      await request.put(base + "/autonomy-profile", {
        data: { base_level: "A1", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  const root = await request.post("/api/v1/chats", {
    data: {
      client_message_id: crypto.randomUUID(),
      initial_message: "Уточни условия поставки для этой закупки."
    }
  });
  expect(root.status()).toBe(201);
  const original = (await root.json()) as GeneralChatMessageAcceptedResponse;
  await request.get(original.stream_url);
  await page.goto("/?chat=" + original.chat.id);
  await page.getByRole("button", { name: "Действия с ответом" }).last().click();
  await page.getByRole("button", { name: "Начать новый чат с этого ответа", exact: true }).click();
  const origin = page.getByRole("link", { name: "Исходный ответ", exact: true });
  await expect(origin).toBeVisible();
  const originUrl = (await origin.getAttribute("href"))!;
  expect(new URL(originUrl, page.url()).searchParams.get("chat")).toBe(original.chat.id);
  const forkId = new URL(page.url()).searchParams.get("chat")!;
  const offer = (supplier: string, unitPrice: number) => ({
    supplier,
    currency: "RUB",
    lines: [{ itemId: "00123", quantity: 1, unit: "шт", unitPrice }]
  });
  await page.getByLabel("Сообщение Kosmora").fill("Сверить документы поставки.");
  await page.getByLabel("Текстовые файлы и код").setInputFiles({
    name: "точное-требование.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        requirements: [{ itemId: "00123", label: "Позиция 00123", quantity: 1, unit: "шт" }],
        offers: [offer("Альфа", 19700)]
      })
    )
  });
  await expect(page.getByRole("list", { name: "Прикреплённые файлы" })).toContainText(
    "точное-требование.json"
  );
  const sent = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/chats/" + forkId + "/messages" &&
      response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  const created = await sent;
  expect(created.status()).toBe(202);
  const chat = (await created.json()) as GeneralChatMessageAcceptedResponse;
  const source = `/?chat=${chat.chat.id}&message=${chat.user_message.id}&mode=kosmora`;
  const other = await context.newPage();
  const open = async (tab: typeof page) => {
    await tab.goto(source);
    await tab.getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true }).click();
    const form = tab.getByRole("region", { name: "Передача в Koswork" });
    await form.getByRole("combobox", { name: "Проект" }).selectOption(projectId);
    await expect(form).toContainText("Версия материалов проекта 0.");
    return form;
  };
  const firstForm = await open(page);
  const secondForm = await open(other);
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 0, instructions: "Новая инструкция из другой вкладки.", attachments: [] }
      })
    ).status()
  ).toBe(200);
  const create = (form: typeof firstForm) =>
    form.getByRole("button", {
      name: "Создать задачу сравнения",
      exact: true
    });
  await create(firstForm).click();
  await expect(firstForm.getByRole("alert")).toContainText("Материалы проекта изменились.");
  await expect(firstForm).toContainText("Новая инструкция из другой вкладки.");
  await create(secondForm).click();
  await expect(secondForm.getByRole("alert")).toContainText("Материалы проекта изменились.");
  await expect(secondForm).toContainText("Версия материалов проекта 1.");

  let acknowledge!: (work: ManagerWork) => void;
  const accepted = new Promise<ManagerWork>((resolve) => {
    acknowledge = resolve;
  });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const path = base + "/work/supplier-handoff";
  await page.route("**" + path, async (route) => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    acknowledge((await response.json()) as ManagerWork);
    await held;
    await route.abort("connectionreset");
  });
  await create(firstForm).click();
  const first = await accepted;
  try {
    let captureSecond!: (result: { status: number; work: ManagerWork }) => void;
    const duplicate = new Promise<{ status: number; work: ManagerWork }>((resolve) => {
      captureSecond = resolve;
    });
    await other.route("**" + path, async (route) => {
      const response = await route.fetch();
      captureSecond({ status: response.status(), work: (await response.json()) as ManagerWork });
      await route.fulfill({ response });
    });
    await create(secondForm).click();
    const { status, work: second } = await duplicate;
    expect(status).toBe(201);
    expect(second.id, "an identical confirmed set has one Work ID").toBe(first.id);
    expect(second.request.client_request_id).toBe(first.request.client_request_id);
    expect(second.supplier_handoff?.materials_version).toBe(1);
  } finally {
    release();
  }
  await expect(firstForm.getByRole("alert")).toContainText("Ответ не получен.");
  const picked = firstForm.getByRole("checkbox", { name: "точное-требование.json" });
  await picked.uncheck();
  await firstForm.getByRole("button", { name: "Найти прежнюю отправку" }).click();
  await expect(firstForm.getByRole("link", { name: "Открыть принятую задачу" })).toHaveAttribute(
    "href",
    new RegExp("work=" + first.id)
  );
  await picked.check();
  await expect(other).toHaveURL(new RegExp("work=" + first.id));
  await page.unroute("**" + path);
  expect(
    (
      await request.put(base + "/materials", {
        data: { version: 1, instructions: "Поздняя версия после принятого POST.", attachments: [] }
      })
    ).status()
  ).toBe(200);
  await page.reload();
  await page.getByRole("button", { name: "Сравнить поставщиков в Koswork", exact: true }).click();
  await expect(firstForm).toContainText("Версия материалов проекта 2.");
  await expect(firstForm).toContainText("проверяется прежняя отправка с версией материалов 1");
  await create(firstForm).click();
  await expect(page).toHaveURL(new RegExp("work=" + first.id));
  const workPath = base + "/work/" + first.id;
  const getWork = async () => (await (await request.get(workPath)).json()) as ManagerWork;
  await page.getByRole("button", { name: "Подтвердить план", exact: true }).click();
  const clarification = page.getByRole("form", { name: "Уточнение сравнения поставщиков" });
  await expect(clarification).toContainText("дополнительное предложение");
  const question = await getWork();
  await page.reload();
  await expect(clarification).toBeVisible();
  const answer = JSON.stringify({ offers: [offer("Бета", 19000)] });
  await clarification.getByLabel("Недостающие данные JSON").fill(answer);
  await clarification.getByRole("button", { name: "Продолжить сравнение" }).click();
  await expect(
    page.getByText("Профиль проекта запрещает сохранение файлов.", { exact: true })
  ).toBeVisible();
  const atPublish = await getWork();
  expect(atPublish.supplier_clarification?.answer).toBe(answer);
  const retry = await request.post(workPath + "/supplier-answer", {
    data: { expected_version: question.version, answer }
  });
  expect(retry.status()).toBe(200);
  expect(await retry.json()).toMatchObject({ id: first.id, version: atPublish.version });
  expect(
    (
      await request.post(workPath + "/supplier-answer", {
        data: {
          expected_version: question.version,
          answer: JSON.stringify({ offers: [offer("Гамма", 18500)] })
        }
      })
    ).status()
  ).toBe(409);
  const policy = (await (await request.get(base + "/autonomy-profile")).json()) as {
    profile: { version: number };
  };
  const draft = atPublish.draft!;
  const permit = await request.put(base + "/autonomy-profile", {
    data: {
      base_level: "A2",
      expected_version: policy.profile.version,
      overrides: [
        {
          override_id: "confirm-this-publication",
          capability_id: "workspace.write",
          mode: "CONFIRM",
          object_ids: draft.files.map(({ name }) => first.id + "/" + name),
          purpose:
            "Publish work files " +
            createHash("sha256").update(JSON.stringify(draft)).digest("hex"),
          valid_until: null,
          remaining_uses: 1
        }
      ]
    }
  });
  expect(permit.status(), await permit.text()).toBe(200);
  await page.getByRole("button", { name: "Продолжить", exact: true }).click();
  await expect(
    page.getByText("Подтвердите сохранение в центре управления, затем продолжите работу.", {
      exact: true
    })
  ).toBeVisible();
  const waiting = await getWork();
  expect(waiting).toMatchObject({
    status: "blocked",
    stage: "publish",
    error_code: "WAITING_CONFIRMATION"
  });
  expect(waiting.confirmation_id).toBeTruthy();
  await page.getByRole("link", { name: "Исходное сообщение Kosmora" }).click();
  const progress = page.getByRole("region", { name: "Поручение из этого сообщения" });
  await expect(progress.locator("[data-work-id]")).toHaveAttribute("data-work-id", first.id);
  await expect(origin).toHaveAttribute("href", originUrl);
  let mode: "offline" | "online" | "late" = "offline";
  let lateReads = 0;
  await page.route("**" + workPath, async (route) => {
    if (mode === "offline") await route.abort("connectionreset");
    else if (mode === "online") await route.continue();
    else {
      lateReads++;
      await route.fulfill({ json: waiting });
    }
  });
  const wake = async () => {
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
  };
  await wake();
  await expect(progress.getByRole("alert")).toContainText("Связь прервана");
  mode = "online";
  await wake();
  await expect(progress.getByRole("alert")).toHaveCount(0);
  await other.reload();
  await other.getByRole("button", { name: "Остановить задачу", exact: true }).click();
  await expect(other.getByRole("status").filter({ hasText: /^Отменено$/ })).toBeVisible();
  const cancelled = await getWork();
  expect((await request.get(workPath + "/files/supplier-comparison.csv")).status()).toBe(404);
  await wake();
  const status = progress.locator("[data-work-version]");
  await expect(status).toHaveAttribute("data-work-version", String(cancelled.version));
  mode = "late";
  await wake();
  await expect.poll(() => lateReads).toBeGreaterThan(0);
  await expect(status).toContainText("Задача отменена");
  await expect(status).toHaveAttribute("data-work-version", String(cancelled.version));
  expect(
    cancelled.events.filter(({ message }) => message === "Уточнение владельца принято")
  ).toHaveLength(1);
  const foreign = await context.newPage();
  await foreign.setExtraHTTPHeaders({ "x-kosmora-e2e-chat-owner": "b" });
  const denied = await foreign.request.get(workPath, {
    headers: { "x-kosmora-e2e-chat-owner": "b" }
  });
  expect(denied.status()).toBe(404);
  await foreign.goto(source);
  await expect(foreign.getByText("Сверить документы поставки.", { exact: true })).toHaveCount(0);
  const proofPath = info.outputPath("two-tab-handoff.json");
  await writeFile(
    proofPath,
    JSON.stringify(
      {
        chat: chat.chat.id,
        message: chat.user_message.id,
        projectId,
        work: first.id,
        request: first.request.client_request_id,
        initial_work_version: first.version,
        materials: first.materials?.version,
        current_materials: 2,
        original_answer: originUrl,
        question_version: question.version,
        publication_gate_version: atPublish.version,
        tool_waiting_version: waiting.version,
        confirmation: waiting.confirmation_id,
        cancelled_version: cancelled.version,
        late_reads: lateReads,
        foreign_http: denied.status()
      },
      null,
      2
    ) + "\n"
  );
  await info.attach("two-tab-handoff", {
    path: proofPath,
    contentType: "application/json"
  });
});
