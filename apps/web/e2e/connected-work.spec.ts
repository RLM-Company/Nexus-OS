import { expect, test } from "@playwright/test";

test("reviews a connection action in Work and disables an obsolete confirmation after reload", async ({
  page,
  request
}) => {
  test.setTimeout(75_000);
  const created = await request.post("/api/v1/projects", {
    data: { initial_message: "Сделай контрольный отчёт", client_message_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  const path = "/api/v1/projects/" + project.id;
  const profile = await request.put(path + "/autonomy-profile", {
    data: { base_level: "A2", overrides: [], expected_version: 1 }
  });
  expect(profile.status()).toBe(200);
  const sources = [
    { id: crypto.randomUUID(), source_project: "Закупка A", source_version: 3 },
    { id: crypto.randomUUID(), source_project: "Закупка A", source_version: 4 },
    { id: crypto.randomUUID(), source_project: "Закупка B", source_version: 3 }
  ].map((source, index) => ({
    ...source,
    name: "fixture.md",
    sha256: String(index + 1).repeat(64),
    snapshot_id: crypto.randomUUID(),
    connection_id: crypto.randomUUID()
  }));
  let driveConnected = true;
  await page.route("**" + path + "/work/drive-materials", (route) =>
    route.fulfill({ json: { items: driveConnected ? sources : [] } })
  );
  await page.route("**" + path + "/work/drive-materials/preview", (route) => {
    const source = sources[0]!;
    expect(route.request().postDataJSON()).toEqual({
      id: source.id,
      connection_id: source.connection_id,
      source_version: source.source_version,
      sha256: source.sha256
    });
    return driveConnected
      ? route.fulfill({ json: { source, content: "exact fixture bytes", bytes: 19 } })
      : route.fulfill({ status: 409, json: { error: "DRIVE_AUTH_REQUIRED" } });
  });
  await page.route("**" + path + "/work", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { drive_source?: { id: string } };
    if (!body.drive_source) return route.fallback();
    expect(body.drive_source.id).toBe(sources[0]!.id);
    expect(driveConnected).toBe(false);
    return route.fulfill({ status: 409, json: { error: "DRIVE_AUTH_REQUIRED" } });
  });
  await page.route("**" + path + "/integrations/services", (route) =>
    route.fulfill({
      json: { stopped: false, services: [{ id: "gmail", account: { write_enabled: true } }] }
    })
  );
  type Binding = { id: string; version: number };
  let preview:
    | {
        operation_id: string;
        receipt_url: string;
        request_id: string;
        argument_version: number;
        status: string;
        reason: string | null;
        previous_value: boolean;
        arguments: { target_id: string; value: boolean; work_result: Binding };
      }
    | undefined;
  const writes = path + "/integrations/accounts/gmail/writes";
  await page.route("**" + writes + "?*", (route) =>
    route.fulfill({ json: { operations: preview ? [preview] : [] } })
  );
  await page.route("**" + writes + "/preview", async (route) => {
    const { request_id, arguments: args } = route.request().postDataJSON() as {
      request_id: string;
      arguments: NonNullable<typeof preview>["arguments"];
    };
    expect(args).toMatchObject({ target_id: "fixture_message", value: true });
    const check = await request.get(path + "/work/" + args.work_result.id);
    expect(await check.json()).toMatchObject({
      version: args.work_result.version,
      status: "completed"
    });
    const previous = preview;
    preview = {
      operation_id: previous?.operation_id ?? crypto.randomUUID(),
      receipt_url: "/?surface=apps",
      request_id,
      argument_version: (previous?.argument_version ?? 0) + 1,
      status: "preview",
      reason: null,
      previous_value: Boolean(previous),
      arguments: args
    };
    await route.fulfill({ json: preview });
  });
  await page.route("**" + writes + "/*/confirm", (route) => {
    expect(route.request().postDataJSON()).toEqual({ argument_version: 1 });
    preview = { ...preview!, reason: "SERVICE_PREVIEW_STALE" };
    return route.fulfill({
      status: 409,
      json: { error: { code: "SERVICE_PREVIEW_STALE" } }
    });
  });
  await page.goto("/?project=" + project.id + "&view=plan");
  const work = page.getByRole("region", { name: "Выполнение задачи Manager", exact: true });
  await work.getByText("Материал из Google Drive", { exact: true }).click();
  const versions = work.getByLabel("Версия файла");
  await expect(
    versions.getByRole("option", { name: "fixture.md · версия 3 · Закупка A" })
  ).toHaveCount(1);
  await expect(
    versions.getByRole("option", { name: "fixture.md · версия 3 · Закупка B" })
  ).toHaveCount(1);
  await work
    .getByRole("textbox", { name: "Задача для выполнения" })
    .fill("Сделай контрольный отчёт");
  const create = work.getByRole("button", { name: "Создать файлы", exact: true });
  await versions.selectOption(sources[0]!.id);
  await expect(work.getByText(sources[0]!.sha256, { exact: true })).toBeVisible();
  await expect(create).toBeDisabled();
  const openSnapshot = work.getByRole("button", { name: "Проверить и открыть снимок Drive" });
  await openSnapshot.click();
  const snapshot = work.getByLabel("Содержимое снимка Drive");
  await expect(snapshot).toHaveText("exact fixture bytes");
  await expect(create).toBeEnabled();
  await versions.selectOption(sources[1]!.id);
  await expect(snapshot).toHaveCount(0);
  await expect(create).toBeDisabled();
  await versions.selectOption(sources[0]!.id);
  await openSnapshot.click();
  await expect(create).toBeEnabled();
  driveConnected = false;
  await create.click();
  await expect(work.getByRole("alert")).toContainText("Доступ к Google Drive отозван");
  await expect(snapshot).toHaveCount(0);
  await expect(create).toBeDisabled();
  await openSnapshot.click();
  await expect(work.getByRole("alert")).toContainText("Доступ к Google Drive отозван");
  await expect(create).toBeDisabled();
  await versions.selectOption("");
  await create.click();
  await work.getByText("Gmail · Установить или снять звезду", { exact: true }).click();
  await work.getByLabel("Идентификатор письма").fill("fixture_message");
  await work.getByRole("button", { name: "Предпросмотр изменения" }).click();
  const confirm = work.getByRole("button", { name: "Подтвердить изменение" });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(work.getByText("Объект изменился или предпросмотр устарел.")).toBeVisible();
  await expect(confirm).toBeDisabled();
  await page.reload();
  await work.getByText("Gmail · Установить или снять звезду", { exact: true }).click();
  await expect(confirm).toBeDisabled();
  await work.getByRole("button", { name: "Обновить предпросмотр" }).click();
  await expect(work.getByText(/fixture_message · со звездой → со звездой/)).toBeVisible();
  await expect(confirm).toBeEnabled();
  await work.getByRole("button", { name: "Принять результат", exact: true }).click();
  await expect(confirm).toBeDisabled();
  await page.reload();
  await work.getByText("Gmail · Установить или снять звезду", { exact: true }).click();
  await expect(
    work.getByText("Версия результата изменилась. Нужен новый предпросмотр.")
  ).toBeVisible();
  await expect(confirm).toBeDisabled();
});
