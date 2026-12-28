import { expect, test, type Page, type Route } from "@playwright/test";
import { isWorkspaceWrite } from "./fixtures/navigation-writes";
import { formaFixtureRecord } from "./fixtures/forma-model";

// First-run profile onboarding has its own spec; its modal would intercept
// clicks here. Mark it done locally without changing product behaviour.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("kosmora:profile-onboarding.v1", "done");
    } catch {
      /* Storage may be unavailable; the tests still exercise the surface. */
    }
  });
});

type CheckFixture = {
  exitCode?: number | null;
  cleanupVerified?: boolean;
  status?: string;
  check_type?: "syntax" | "node-test";
};

function requestFields(route: Route): Record<string, unknown> {
  const input: unknown = route.request().postDataJSON();
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Expected a JSON request object");
  return input as Record<string, unknown>;
}

async function scenario(
  page: Page,
  lostPublish:
    | false
    | "after-start"
    | "after-start-pending"
    | "after-commit"
    | "before-start"
    | "base-changed" = false,
  proof: CheckFixture | ((check: number) => CheckFixture) = {},
  expectedReview: (review: number) => string = () => "export const value = 3;",
  repairCapability: boolean | number = false,
  modelSource?: string
) {
  let publications = 0;
  let reconciliations = 0;
  let checks = 0;
  let reviews = 0;
  let repairs = 0;
  let created = false;
  let run: Record<string, unknown> = {
    id: "run-1",
    editor_scope: "c".repeat(64),
    repository: "RLM-Company/Nexus-OS",
    version: 1,
    status: "proposed",
    ...(repairCapability
      ? {
          capabilities: { repair_once: typeof repairCapability === "number" ? repairCapability : 2 }
        }
      : {}),
    task: "Исправь неверный результат",
    base_branch: "main",
    base_sha: "a".repeat(40),
    proposal_hash: "p".repeat(64),
    proposal_snapshot_digest: "s".repeat(64),
    proposal_diff:
      "--- a/src/value.js\n+++ b/src/value.js\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = 2;\n",
    proposal: modelSource
      ? [{ path: "model.forma", before: null, content: modelSource }]
      : [
          {
            path: "src/value.js",
            before: "export const value = 1;",
            content: "export const value = 2;"
          },
          { path: "src/unrelated.js", before: "// original", content: "// changed" }
        ],
    log: [{ at: "2026-10-08T00:00:00Z", event: "repository_read" }]
  };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    let data: unknown;
    if (url.pathname === "/api/v1/projects")
      data = { items: [{ id: "project-1", title: "Проект" }] };
    else if (url.pathname === "/api/v1/github/status")
      data = { configured: true, repository: "RLM-Company/Nexus-OS", default_branch: "main" };
    else if (url.pathname.endsWith("/github-issues"))
      data = { repository: run.repository, items: [], page: 1, next_page: null, limited: false };
    else if (url.pathname.endsWith("/code-agent")) {
      if (route.request().method() === "GET") data = { items: created ? [run] : [] };
      else {
        expect(route.request().postDataJSON()).toEqual({
          client_request_id: expect.any(String),
          task: "Исправь неверный результат",
          base_branch: "main"
        });
        created = true;
        data = run;
      }
    } else if (url.pathname.endsWith("/invalidate-review")) {
      const input = requestFields(route);
      const parent =
        (run.draft as { plan: { review_hash: string } } | undefined)?.plan.review_hash ?? null;
      if (input.expected_review_hash !== parent) {
        await route.fulfill({ status: 409, json: { error: { code: "STALE_REVIEW" } } });
        return;
      }
      run = {
        ...run,
        status: run.draft ? "review" : "proposed",
        check: undefined,
        publication_token: undefined,
        proposal_check: undefined
      };
      data = run;
    } else if (url.pathname.endsWith("/preview-diff")) {
      const input = requestFields(route);
      expect(input.base_sha).toBe("a".repeat(40));
      expect(input.snapshot_digest).toBe("s".repeat(64));
      expect(input.proposal_hash).toBe(run.proposal_hash);
      if (typeof input.diff !== "string") throw new Error("Expected patch text");
      expect(input.diff).toContain("@@ -1,9 +1,9 @@");
      data = {
        files: [
          {
            path: "src/value.js",
            before: "export const value = 1;",
            content: "export const value = 3;"
          }
        ],
        normalizedDiff: input.diff.replace("@@ -1,9 +1,9 @@", "@@ -1 +1 @@"),
        normalizations: [
          { path: "src/value.js", line: 3, before: "@@ -1,9 +1,9 @@", after: "@@ -1 +1 @@" }
        ],
        baseSha: "a".repeat(40),
        snapshotDigest: "s".repeat(64),
        resultDigest: "r".repeat(64)
      };
    } else if (url.pathname.endsWith("/review")) {
      const input = requestFields(route);
      const parent =
        (run.draft as { plan: { review_hash: string } } | undefined)?.plan.review_hash ?? null;
      if (input.expected_review_hash !== parent) {
        await route.fulfill({ status: 409, json: { error: { code: "STALE_REVIEW" } } });
        return;
      }
      reviews++;
      expect(input.proposal_hash).toBe(run.proposal_hash);
      expect(input.files).toEqual([{ path: "src/value.js", content: expectedReview(reviews) }]);
      run = {
        ...run,
        version: Number(run.version) + 1,
        status: "review",
        check: undefined,
        draft: {
          id: "draft-1",
          status: "review",
          plan: {
            review_hash: `review-${reviews}`,
            branch: "cosmora/change-draft-1",
            title: "Исправление результата",
            files: input.files
          }
        }
      };
      data = run;
    } else if (url.pathname.endsWith("/check")) {
      checks++;
      const hash = (run.draft as { plan: { review_hash: string } }).plan.review_hash;
      expect(route.request().postDataJSON()).toEqual({
        review_hash: hash,
        check: "syntax",
        approve: true
      });
      run = {
        ...run,
        version: Number(run.version) + 1,
        status: "checked",
        publication_token: "publication-token-1",
        check: {
          status: "passed",
          check_type: "syntax",
          review_hash: hash,
          stdout: "syntax checked",
          exitCode: 0,
          cleanupVerified: true,
          journal: [{ event: "completed" }],
          ...(typeof proof === "function" ? proof(checks) : proof)
        }
      };
      data = run;
    } else if (url.pathname.endsWith("/repair")) {
      throw new Error("Versioned web must never dispatch the legacy paid repair route");
    } else if (url.pathname.endsWith("/repair-v2")) {
      const input = requestFields(route);
      if (input.expected_run_version !== run.version) {
        await route.fulfill({ status: 409, json: { error: { code: "STALE_CHECK" } } });
        return;
      }
      repairs++;
      expect(run.capabilities).toEqual({ repair_once: 2 });
      expect(repairs).toBe(1);
      const source = run.draft as { plan: { review_hash: string } };
      expect(route.request().postDataJSON()).toEqual({
        review_hash: source.plan.review_hash,
        expected_run_version: run.version,
        client_request_id: expect.stringMatching(/^[a-f0-9-]{36}$/u),
        approve: true
      });
      run = {
        ...run,
        status: "proposed",
        proposal_hash: "q".repeat(64),
        proposal: [
          {
            path: "src/value.js",
            before: "export const value = 1;",
            content: "export const value = 4;"
          }
        ],
        proposal_diff:
          "--- a/src/value.js\n+++ b/src/value.js\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = 4;\n",
        repair_request: {
          review_hash: source.plan.review_hash,
          state: "proposed",
          source_snapshot_digest: "s".repeat(64),
          source_check: {
            ...(run.check as object),
            stdout: "syntax checked",
            stderr: "fixture failure"
          }
        },
        draft: undefined,
        check: undefined,
        publication_token: undefined
      };
      data = run;
    } else if (url.pathname.endsWith("/publish")) {
      publications++;
      const draft = run.draft as { plan: { review_hash: string } };
      expect(route.request().postDataJSON()).toEqual({
        review_hash: draft.plan.review_hash,
        publication_token: run.publication_token,
        check: "syntax",
        approve: true
      });
      if (lostPublish === "base-changed") {
        run = {
          ...run,
          version: Number(run.version) + 1,
          error: "GITHUB_BASE_CHANGED",
          publication_token: undefined
        };
        await route.abort("failed");
        return;
      }
      if (lostPublish && lostPublish !== "after-commit" && publications === 1) {
        if (lostPublish !== "before-start")
          run = { ...run, status: "uncertain", error: "RECONCILIATION_REQUIRED" };
        await route.abort("failed");
        return;
      }
      run = {
        ...run,
        status: "published",
        draft: {
          ...draft,
          status: "published",
          pr_url: "https://github.com/RLM-Company/Nexus-OS/pull/1000"
        }
      };
      if (lostPublish === "after-commit" && publications === 1) {
        await route.abort("failed");
        return;
      }
      data = run;
    } else if (url.pathname.endsWith("/reconcile")) {
      reconciliations++;
      if (lostPublish === "after-start-pending" && reconciliations === 1) {
        data = run;
      } else if (lostPublish === "before-start") {
        run = { ...run, status: "checked", publication_token: "publication-token-2" };
        data = run;
      } else {
        run = {
          ...run,
          status: "published",
          error: undefined,
          draft: {
            ...(run.draft as object),
            status: "published",
            pr_url: "https://github.com/RLM-Company/Nexus-OS/pull/1000"
          }
        };
        data = run;
      }
    } else data = run;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(data)
    });
  });
  return {
    publications: () => publications,
    reconciliations: () => reconciliations,
    checks: () => checks,
    repairs: () => repairs,
    snapshot: () => structuredClone(run),
    concurrentFailedCheck: () => {
      run = {
        ...run,
        version: Number(run.version) + 1,
        publication_token: undefined,
        check: {
          ...(run.check as object),
          check_type: "node-test",
          stderr: "another tab failed a different check"
        }
      };
    },
    concurrentReview: () => {
      const draft = run.draft as { plan: { review_hash: string; files: unknown[] } };
      run = {
        ...run,
        draft: {
          ...draft,
          plan: {
            ...draft.plan,
            review_hash: "remote-review",
            files: [{ path: "src/value.js", content: "export const value = 99;" }]
          }
        },
        publication_token: "remote-token"
      };
    }
  };
}

test("dictates a Koscode goal, then cancels only the confirmed run by voice", async ({ page }) => {
  const fixture = await scenario(page);
  let snapshot = { ...fixture.snapshot(), id: "run-1", status: "running", version: 1 };
  let cancels = 0;
  await page.route("**/api/v1/projects/project-1/code-agent", (route) =>
    route.request().method() === "POST" ? route.fulfill({ json: snapshot }) : route.fallback()
  );
  await page.route("**/api/v1/projects/project-1/code-agent/run-1", (route) =>
    route.fulfill({ json: snapshot })
  );
  await page.route("**/api/v1/projects/project-1/code-agent/run-1/cancel", (route) => {
    expect(route.request().method()).toBe("POST");
    cancels++;
    snapshot = { ...snapshot, status: "cancelled", version: 2 };
    return route.fulfill({ json: snapshot });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(new MediaStream()) }
    });
    let turn = 0;
    const phrases = ["Исправь неверный результат", "неизвестная команда", "стоп"];
    Reflect.set(
      window,
      "SpeechRecognition",
      class {
        onresult?: (event: unknown) => void;
        onend?: () => void;
        start() {
          const event = {
            resultIndex: 0,
            results: [[{ transcript: phrases[turn++] }]]
          };
          this.onresult?.(event);
          this.onresult?.(event);
          this.onend?.();
        }
      }
    );
  });
  let creates = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/code-agent"))
      creates++;
  });
  await page.goto("/code-agent?project=project-1");
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  await expect(page.getByLabel("Задача", { exact: true })).toHaveValue(
    "Исправь неверный результат"
  );
  expect(creates).toBe(0);
  await page.getByRole("button", { name: "Предложить исправление" }).click();
  await expect(
    page.getByText("Чтение репозитория и подготовка изменений", { exact: true })
  ).toBeVisible();
  await page.getByLabel("Голосовая отмена", { exact: true }).click();
  const listen = page.getByRole("button", { name: "Распознать команду" });
  await listen.click();
  await expect(page.getByText("Скажите «стоп», чтобы отменить текущую работу.")).toBeVisible();
  expect(cancels).toBe(0);
  await listen.click();
  await expect(page.getByText("Отменено", { exact: true }).first()).toBeVisible();
  expect(cancels).toBe(1);
  expect(creates).toBe(1);
});

async function prepare(page: Page, navigate = true, editProposal = true) {
  if (navigate) await page.goto("/code-agent");
  await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
  await page.getByRole("button", { name: "Предложить исправление" }).click();
  await expect(page.getByLabel("Просмотр изменений")).toContainText("export const value = 1;");
  await page.getByRole("checkbox", { name: "src/unrelated.js", exact: true }).uncheck();
  if (editProposal)
    await page.getByLabel("+ Итоговое содержимое: src/value.js").fill("export const value = 3;");
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  const check = page.getByRole("button", { name: "Запустить проверку", exact: true });
  await expect(check).toBeDisabled();
  await page
    .getByRole("checkbox", { name: "Разрешаю запуск выбранной проверки для этих изменений" })
    .check();
  await check.click();
  await expect(page.getByLabel("Результат проверки")).toContainText("syntax checked");
  const terminal = page.getByRole("region", { name: "Вывод исполнителя" });
  expect(
    await terminal
      .getByRole("button", { name: "stdout", exact: true })
      .evaluate((el) => getComputedStyle(el).backgroundColor)
  ).toBe("rgba(0, 0, 0, 0)");
  await terminal.getByRole("button", { name: "stderr", exact: true }).click();
  await expect(terminal).toContainText("Поток stderr пуст.");
  await expect(terminal.getByLabel("Стандартный вывод", { exact: true })).toHaveCount(0);
  await terminal.getByRole("button", { name: "stdout", exact: true }).click();
  await expect(terminal.getByLabel("Стандартный вывод", { exact: true })).toHaveText(
    "syntax checked"
  );
  await page.screenshot({ path: "../../qa/koswork-code-terminal.png", fullPage: true });
}

test("Forma source edits update the Koscode file and respect its selection", async ({ page }) => {
  const original = "body = box(1, 1, 1)";
  await scenario(page, false, {}, undefined, false, original);
  await page.goto("/code-agent");
  await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
  await page.getByRole("button", { name: "Предложить исправление" }).click();
  const modelSource = page
    .getByRole("region", { name: "3D-моделирование Forma" })
    .getByRole("textbox", { name: "Исходник Forma-Pipe" });
  const file = page.getByLabel("+ Итоговое содержимое: model.forma");
  await expect(modelSource).toHaveValue(original);
  await modelSource.fill("body = box(2, 1, 1)");
  await expect(file).toHaveValue("body = box(2, 1, 1)");
  await file.fill("body = box(3, 1, 1)");
  await expect(modelSource).toHaveValue("body = box(3, 1, 1)");
  await page.getByRole("checkbox", { name: "model.forma", exact: true }).uncheck();
  await expect(modelSource).toBeDisabled();
  await expect(file).toBeDisabled();
});

for (const concurrentEdit of [false, true]) {
  test(`Forma agent ${concurrentEdit ? "preserves a concurrently edited" : "updates the selected"} Koscode file`, async ({
    page
  }) => {
    const original = "body = box(1,1,1)";
    const generated = "body = box(2,1,1)";
    const result = formaFixtureRecord(generated);
    let finish: (() => void) | undefined;
    let completed = false;
    await page.exposeFunction("formaRequest", async (input: { action: string }) => {
      if (input.action === "status") return { ok: true, installed: true, agent_supported: true };
      if (input.action === "history") return { ok: true, records: completed ? [result] : [] };
      if (input.action === "agent-status") return { ok: true, agent: null };
      if (input.action === "agent") {
        if (concurrentEdit)
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        completed = true;
        return { ok: true, record: result, agent: null };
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
    await scenario(page, false, {}, undefined, false, original);
    await page.goto("/code-agent");
    await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
    await page.getByRole("button", { name: "Предложить исправление" }).click();
    const panel = page.getByRole("region", { name: "3D-моделирование Forma" });
    await panel.getByRole("textbox", { name: "Задача для 3D-агента" }).fill("Измени ящик");
    await panel.getByRole("button", { name: "Запустить 3D-агента", exact: true }).click();
    const file = page.getByLabel("+ Итоговое содержимое: model.forma");
    if (concurrentEdit) {
      await expect.poll(() => !!finish).toBe(true);
      await file.fill("body = box(4,1,1)");
      finish!();
      await expect(panel.getByText(/Файл или сцена изменились во время работы/)).toBeVisible();
      await expect(file).toHaveValue("body = box(4,1,1)");
    } else await expect(file).toHaveValue(generated);
    await expect(panel.getByRole("button", { name: "Скачать GLB", exact: true })).toBeVisible();
  });
}

test("blocks publication when the selected check command changes", async ({ page }) => {
  const state = await scenario(page);
  await prepare(page);
  const review = page.getByRole("region", { name: "Проверка и публикация" });
  const permission = review.getByRole("checkbox", { name: /Подтверждаю создание/ });
  await expect(permission).toBeEnabled();
  await permission.check();
  await review.getByRole("combobox", { name: "Проверка" }).selectOption("node-test");
  await expect(
    review.getByText("Выбрана другая команда. Запустите её перед публикацией.")
  ).toBeVisible();
  await expect(permission).not.toBeChecked();
  await expect(review.getByRole("button", { name: "Создать черновик PR в GitHub" })).toBeDisabled();
  expect(state.publications()).toBe(0);
});

test("starts a task with the chosen GitHub branch and repository files", async ({ page }) => {
  const state = await scenario(page);
  await page.route("**/api/v1/github/branches", (route) =>
    route.fulfill({ json: { items: [{ name: "fixture-branch" }], next_page: null } })
  );
  await page.route("**/api/v1/projects/project-1/code-agent", async (route) => {
    if (route.request().method() === "GET") return route.fallback();
    expect(route.request().postDataJSON()).toEqual({
      client_request_id: expect.any(String),
      task: "Исправь неверный результат",
      base_branch: "fixture-branch",
      files: ["src/value.js"]
    });
    await route.fulfill({ json: { ...state.snapshot(), base_branch: "fixture-branch" } });
  });
  await page.goto("/code-agent");
  await expect(page.getByLabel("Разрешённый репозиторий")).toHaveValue("RLM-Company/Nexus-OS");
  await page.getByRole("button", { name: "Загрузить список веток" }).click();
  await expect(page.locator("#code-agent-branches option")).toHaveAttribute(
    "value",
    "fixture-branch"
  );
  await page.getByLabel("Базовая ветка").fill("fixture-branch");
  await page.getByLabel("Файлы для чтения", { exact: false }).fill("src/value.js");
  await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
  await page.getByRole("button", { name: "Предложить исправление" }).click();
  await expect(page.getByRole("region", { name: "Состояние задачи" })).toContainText(
    "fixture-branch"
  );
  await expect(page).toHaveURL(/run=run-1$/);
});

test("creates a Code project directly without starting a model task", async ({ page }) => {
  await scenario(page);
  let posts = 0;
  await page.route("**/api/v1/code-projects", async (route) => {
    const body = route.request().postDataJSON() as {
      client_project_id: string;
      title: string;
      approve_local_execution: boolean;
    };
    expect(body.approve_local_execution).toBe(true);
    posts++;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        project: { id: body.client_project_id, title: body.title, status: "ACTIVE" }
      })
    });
  });
  await page.goto("/code-agent");
  await page.getByRole("button", { name: "Новый Code-проект", exact: true }).click();
  await expect(page.getByRole("option", { name: "Code-проект", exact: true })).toBeAttached();
  expect(posts).toBe(1);
  await expect(
    page.getByRole("button", { name: "Предложить исправление", exact: true })
  ).toBeDisabled();
});

test("recovers a lost creation response using its request ID without a second generation POST", async ({
  page
}) => {
  await scenario(page);
  let posts = 0;
  let requestId = "";
  await page.route("**/code-agent", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    requestId = (route.request().postDataJSON() as { client_request_id: string }).client_request_id;
    await route.abort("failed");
  });
  await page.goto("/code-agent");
  await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
  await page.getByRole("button", { name: "Предложить исправление", exact: true }).click();
  await expect(page.getByLabel("Просмотр изменений")).toContainText("export const value = 1;");
  expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(posts).toBe(1);
});

test("selects and edits real server proposal, binds check to review and requires exact publication approval", async ({
  page
}) => {
  const state = await scenario(page);
  await prepare(page);
  const publish = page.getByRole("button", { name: "Создать черновик PR в GitHub" });
  await expect(publish).toBeDisabled();
  expect(state.publications()).toBe(0);
  await page.getByLabel("+ Итоговое содержимое: src/value.js").fill("export const value = 4;");
  await expect(
    page.getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
  ).toBeDisabled();
  await expect(publish).toBeDisabled();
  await page.getByLabel("+ Итоговое содержимое: src/value.js").fill("export const value = 3;");
  await expect(publish).toBeDisabled();
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  await page
    .getByRole("checkbox", { name: "Разрешаю запуск выбранной проверки для этих изменений" })
    .check();
  await page.getByRole("button", { name: "Запустить проверку", exact: true }).click();
  await expect(page.getByLabel("Результат проверки")).toContainText("syntax checked");
  await page
    .getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
    .check();
  await publish.click();
  await expect(page.getByRole("link", { name: "Открыть созданный PR" })).toHaveAttribute(
    "href",
    "https://github.com/RLM-Company/Nexus-OS/pull/1000"
  );
  expect(state.publications()).toBe(1);
  expect(state.checks()).toBe(2);
});

test("an old editor cannot overwrite or invalidate a newer saved review", async ({ page }) => {
  const state = await scenario(page, false, {}, (n) => `export const value = ${n === 1 ? 3 : 4};`);
  await prepare(page);
  state.concurrentReview();
  const before = state.snapshot();
  await page.getByLabel("+ Итоговое содержимое: src/value.js").fill("export const value = 4;");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Предложение или просмотр изменились"
  );
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Предложение или просмотр изменились"
  );
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 4;"
  );
  expect(state.snapshot()).toEqual(before);
  expect(state.publications()).toBe(0);
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.getByRole("button", { name: "Загрузить сохранённые правки" }).click();
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 4;"
  );
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Загрузить сохранённые правки" }).click();
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 99;"
  );
  await page.getByLabel("+ Итоговое содержимое: src/value.js").fill("export const value = 4;");
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  await expect(page.getByText("Просмотр соответствует выбранным изменениям.")).toBeVisible();
  expect(state.snapshot().draft).toMatchObject({
    plan: { files: [{ path: "src/value.js", content: "export const value = 4;" }] }
  });
  expect(state.publications()).toBe(0);
});

test("explicit checkpoint restoration also discards unapplied raw diff without restoring old proof", async ({
  page
}) => {
  const state = await scenario(page);
  await prepare(page);
  await page.getByText("Редактировать минимальный diff", { exact: true }).click();
  const raw = page.getByLabel("Редактируемый unified diff");
  const original = await raw.inputValue();
  await raw.fill(original + "# unsaved raw draft\n");
  await expect.poll(() => state.snapshot().status).toBe("review");
  page.once("dialog", (dialog) => void dialog.dismiss());
  await page.getByRole("button", { name: "Загрузить сохранённые правки" }).click();
  await expect(raw).toHaveValue(original + "# unsaved raw draft\n");
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: "Загрузить сохранённые правки" }).click();
  await expect(raw).toHaveValue(original);
  await page.getByText("Редактировать минимальный diff", { exact: true }).click();
  await expect(raw).toBeVisible();
  expect(state.snapshot().check).toBeUndefined();
  expect(state.checks()).toBe(1);
  expect(state.publications()).toBe(0);
});

test("same-document Forward can be cancelled with exact edits retained, then explicitly confirmed", async ({
  page
}) => {
  const state = await scenario(page);
  await page.goto("/code-agent");
  await expect(page.getByRole("combobox", { name: "Проект", exact: true })).toHaveValue(
    "project-1"
  );
  const disconnected = (route: Route) =>
    route.fulfill({
      json: { configured: false, repository: "RLM-Company/Nexus-OS", default_branch: null }
    });
  await page.route("**/api/v1/github/status", disconnected);
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/v1/github/status"
  );
  await page.getByRole("link", { name: "GitHub", exact: true }).click();
  await response;
  await expect(page).toHaveURL(/\/github$/);
  await page.unroute("**/api/v1/github/status", disconnected);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/code-agent$/);
  await prepare(page, false);
  expect(await page.evaluate(() => "navigation" in window)).toBe(true);
  expect(
    await page.evaluate(() =>
      navigation.entries().some((entry) => entry.url?.endsWith("/github") && entry.sameDocument)
    )
  ).toBe(true);
  await page.route("**/api/v1/github/status", disconnected);
  await page.getByLabel("+ Итоговое содержимое: src/value.js").fill("export const value = 4;");
  await expect.poll(() => state.snapshot().status).toBe("review");
  let dialogs = 0;
  page.once("dialog", (dialog) => {
    dialogs++;
    void dialog.dismiss();
  });
  await page.evaluate(() => history.forward());
  await expect.poll(() => dialogs, { timeout: 5000 }).toBe(1);
  await expect(page).toHaveURL(/\/code-agent\?project=project-1&run=run-1$/);
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 4;"
  );
  await page.getByLabel("+ Итоговое содержимое: src/value.js").click();
  let accepted = 0;
  page.once("dialog", (dialog) => {
    accepted++;
    void dialog.accept();
  });
  await page.goForward();
  await expect.poll(() => accepted, { timeout: 5000 }).toBe(1);
  await expect(page).toHaveURL(/\/github$/);
  expect(state.publications()).toBe(0);
});

test("browser Back can be cancelled with edits visible, then explicitly confirmed without workspace writes", async ({
  page
}) => {
  await page.goto("/?surface=code");
  const link = page
    .locator("aside.sidebar")
    .getByRole("link", { name: "Рабочая область", exact: true });
  await expect(link).toHaveAttribute("href", "/code-agent");
  const state = await scenario(page);
  await link.click();
  await expect(page).toHaveURL(/\/code-agent$/);
  await prepare(page, false);
  expect(
    await page.evaluate(() =>
      navigation
        .entries()
        .some((entry) => entry.url && new URL(entry.url).pathname === "/" && entry.sameDocument)
    )
  ).toBe(true);
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  await editor.fill("export const value = 4;");
  await editor.click();
  await expect.poll(() => state.snapshot().status).toBe("review");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (isWorkspaceWrite(request)) writes.push(request.url());
  });
  let declined = 0;
  page.once("dialog", (dialog) => {
    declined++;
    void dialog.dismiss();
  });
  await page.goBack({ waitUntil: "commit", timeout: 2000 }).catch(() => null);
  expect(declined).toBe(1);
  await expect(page).toHaveURL(/\/code-agent\?project=project-1&run=run-1$/);
  await expect(editor).toBeVisible();
  await expect(editor).toHaveValue("export const value = 4;");
  await page.unroute("**/api/v1/**");
  await editor.click();
  let accepted = 0;
  page.once("dialog", (dialog) => {
    accepted++;
    void dialog.accept();
  });
  await page.goBack();
  expect(accepted).toBe(1);
  await expect(page).toHaveURL((url) => url.pathname === "/");
  expect(writes).toEqual([]);
  expect(state.publications()).toBe(0);
});

test("restores the Draft PR automatically when the upstream publication result is unknown", async ({
  page
}) => {
  test.setTimeout(60_000);
  const state = await scenario(page, "after-start");
  await prepare(page);
  await page
    .getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
    .check();
  const publish = page.getByRole("button", { name: "Создать черновик PR в GitHub" });
  await publish.click({ clickCount: 2 });
  const link = page.getByRole("link", { name: "Открыть созданный PR" });
  await expect(link).toHaveAttribute("href", "https://github.com/RLM-Company/Nexus-OS/pull/1000");
  await page.reload();
  await expect(link).toBeVisible();
  await expect(publish).toBeDisabled();
  expect(state.publications()).toBe(1);
});

test("allows explicit read-only reconciliation when the first lookup cannot confirm the PR", async ({
  page
}) => {
  const state = await scenario(page, "after-start-pending");
  await prepare(page);
  await page
    .getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
    .check();
  await page.getByRole("button", { name: "Создать черновик PR в GitHub" }).click();
  const reconcile = page.getByRole("button", { name: "Сверить результат с GitHub" });
  await expect.poll(state.reconciliations).toBe(1);
  await expect(reconcile).toBeEnabled();
  await reconcile.click();
  await expect(page.getByRole("link", { name: "Открыть созданный PR" })).toBeVisible();
  expect(state.publications()).toBe(1);
  expect(state.reconciliations()).toBe(2);
});

test("restores a definitive upstream branch conflict without retrying publication", async ({
  page
}) => {
  const state = await scenario(page, "base-changed");
  await prepare(page);
  await page
    .getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
    .check();
  const publish = page.getByRole("button", { name: "Создать черновик PR в GitHub" });
  await publish.click({ clickCount: 2 });
  const conflict = page.getByText("Базовая ветка изменилась.", { exact: false });
  await expect(conflict).toBeVisible();
  await page.reload();
  await expect(conflict).toBeVisible();
  await expect(publish).toBeDisabled();
  await expect(page.getByRole("button", { name: "Сверить результат с GitHub" })).toHaveCount(0);
  expect(state.publications()).toBe(1);
  expect(state.reconciliations()).toBe(0);
});

test("checks the model proposal, restores it after reload and shows an already created Draft PR after a lost response", async ({
  page
}) => {
  const state = await scenario(page, "after-commit", {}, () => "export const value = 2;");
  let generations = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/code-agent"))
      generations++;
  });
  await page.goto("/code-agent?project=project-1");
  await expect(page.getByRole("combobox", { name: "Проект", exact: true })).toHaveValue(
    "project-1"
  );
  await page.getByLabel("Базовая ветка").fill("main");
  await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
  await page.getByRole("button", { name: "Предложить исправление" }).click();
  await expect(page.getByLabel("Просмотр изменений")).toContainText("+export const value = 2;");
  await page.getByRole("checkbox", { name: "src/unrelated.js", exact: true }).uncheck();
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  await page
    .getByRole("checkbox", { name: "Разрешаю запуск выбранной проверки для этих изменений" })
    .check();
  await page.getByRole("button", { name: "Запустить проверку", exact: true }).click();
  await expect(page.getByLabel("Результат проверки")).toContainText("syntax checked");
  await page.reload();
  await expect(page).toHaveURL(/project=project-1&run=run-1$/);
  await expect(page.getByLabel("Просмотр изменений")).toContainText("+export const value = 2;");
  await expect(page.getByLabel("Результат проверки")).toContainText("syntax checked");
  const publish = page.getByRole("button", { name: "Создать черновик PR в GitHub" });
  await expect(publish).toBeDisabled();
  await page
    .getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
    .check();
  await publish.click({ clickCount: 2 });
  const link = page.getByRole("link", { name: "Открыть созданный PR" });
  await expect(link).toHaveAttribute("href", "https://github.com/RLM-Company/Nexus-OS/pull/1000");
  await page.reload();
  await expect(link).toHaveAttribute("href", "https://github.com/RLM-Company/Nexus-OS/pull/1000");
  await expect(publish).toBeDisabled();
  expect(generations).toBe(1);
  expect(state.checks()).toBe(1);
  expect(state.publications()).toBe(1);
});

test("reconciles a request lost before publication, then uses rotated token only after new approval", async ({
  page
}) => {
  const state = await scenario(page, "before-start");
  await prepare(page);
  const approval = page.getByRole("checkbox", {
    name: "Подтверждаю создание этой ветки",
    exact: false
  });
  const publish = page.getByRole("button", { name: "Создать черновик PR в GitHub" });
  await approval.check();
  await publish.click();
  await page.getByRole("button", { name: "Сверить результат с GitHub" }).click();
  await expect(approval).not.toBeChecked();
  await expect(publish).toBeDisabled();
  expect(state.publications()).toBe(1);
  await approval.check();
  await publish.click();
  await expect(page.getByRole("link", { name: "Открыть созданный PR" })).toBeVisible();
  expect(state.publications()).toBe(2);
});

test("previews normalized editable diff on an exact snapshot before a fresh review", async ({
  page
}) => {
  const state = await scenario(page);
  await page.goto("/code-agent");
  await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
  await page.getByRole("button", { name: "Предложить исправление" }).click();
  await page.getByText("Редактировать минимальный diff", { exact: true }).click();
  await page
    .getByRole("textbox", { name: "Редактируемый unified diff", exact: true })
    .fill(
      "--- a/src/value.js\n+++ b/src/value.js\n@@ -1,9 +1,9 @@\n-export const value = 1;\n+export const value = 3;\n"
    );
  await page
    .getByRole("button", { name: "Проверить diff и перенести в выбранные изменения" })
    .click();
  await expect(
    page.getByRole("group", { name: "Редактор unified diff", exact: true }).getByRole("status")
  ).toContainText("Diff применим. Исправлено заголовков: 1.");
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 3;"
  );
  await expect(
    page.getByRole("checkbox", { name: "src/unrelated.js", exact: true })
  ).not.toBeChecked();
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  await expect(page.getByRole("button", { name: "Создать черновик PR в GitHub" })).toBeDisabled();
  expect(state.checks()).toBe(0);
  expect(state.publications()).toBe(0);
});

for (const proof of [{ exitCode: 1 }, { exitCode: null }, { cleanupVerified: false }]) {
  test(`legacy contradictory proof never enables publication: ${JSON.stringify(proof)}`, async ({
    page
  }) => {
    const state = await scenario(page, false, proof);
    await prepare(page);
    await expect(page.getByLabel("Результат проверки")).toContainText(
      "Успех проверки не подтверждён"
    );
    await expect(
      page.getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
    ).toBeDisabled();
    await expect(page.getByRole("button", { name: "Создать черновик PR в GitHub" })).toBeDisabled();
    expect(state.publications()).toBe(0);
  });
}

test("dirty project changes and new tasks require an explicit discard; cancelling retains exact edits", async ({
  page
}) => {
  const state = await scenario(page);
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({
      json: {
        items: [
          { id: "project-1", title: "Первый" },
          { id: "project-2", title: "Второй" }
        ]
      }
    })
  );
  let creates = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/code-agent")) creates++;
  });
  await prepare(page);
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  const taskDraft = page.getByRole("textbox", { name: "Задача", exact: true });
  const readPaths = page.getByPlaceholder("src/example.js");
  await taskDraft.fill("Контекст первой задачи и проекта");
  await readPaths.fill("src/private-to-project-one.mjs");
  await editor.fill("export const value = 99;");
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption("project-2");
  await expect(page.getByRole("combobox", { name: "Проект", exact: true })).toHaveValue(
    "project-1"
  );
  await expect(editor).toHaveValue("export const value = 99;");
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("button", { name: "Предложить исправление", exact: true }).click();
  expect(creates).toBe(1);
  await expect(editor).toHaveValue("export const value = 99;");
  await expect(taskDraft).toHaveValue("Контекст первой задачи и проекта");
  await expect(readPaths).toHaveValue("src/private-to-project-one.mjs");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption("project-2");
  await expect(page.getByRole("combobox", { name: "Проект", exact: true })).toHaveValue(
    "project-2"
  );
  await expect(editor).toHaveValue("export const value = 3;");
  await expect(taskDraft).toHaveValue("");
  await expect(readPaths).toHaveValue("");
  expect(state.publications()).toBe(0);
});

test("confirmed history selection survives reload and refuses another task's response", async ({
  page
}) => {
  const state = await scenario(page);
  await prepare(page);
  const first = state.snapshot();
  const second = {
    ...first,
    id: "run-2",
    task: "Вторая задача",
    draft: undefined,
    check: undefined,
    publication_token: undefined
  };
  await page.route("**/api/v1/projects/*/code-agent", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { items: [first, second] } })
      : route.fallback()
  );
  await page.route("**/api/v1/projects/project-1/code-agent/run-2", (route) =>
    route.fulfill({ json: second })
  );
  await page.reload();
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  const sessions = page.getByRole("combobox", { name: "Сохранённые задачи" });
  await expect(editor).toHaveValue("export const value = 3;");
  await editor.fill("export const value = 99;");
  await sessions.selectOption("run-2");
  await expect(editor).toHaveValue("export const value = 2;");
  await sessions.selectOption("run-1");
  await expect(editor).toHaveValue("export const value = 99;");
  await expect(page.getByText("Правки ещё не сохранены.", { exact: false })).toBeVisible();
  expect(state.snapshot().proposal).toEqual(first.proposal);
  await sessions.selectOption("run-2");
  await expect(editor).toHaveValue("export const value = 2;");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Вторая задача", exact: true })).toBeVisible();
  await expect(editor).toHaveValue("export const value = 2;");
  await page.route("**/api/v1/projects/project-1/code-agent/run-2", (route) =>
    route.fulfill({ json: first })
  );
  await page.getByRole("button", { name: "Обновить состояние" }).click();
  await expect(
    page.getByText("Ответ не подтверждает запрошенную задачу.", { exact: false })
  ).toBeVisible();
  await expect(editor).toHaveValue("export const value = 2;");
  expect(state.publications()).toBe(0);
});

test("late task responses do not replace the most recently selected task", async ({ page }) => {
  const state = await scenario(page);
  const first = state.snapshot();
  const second = { ...first, id: "run-2", summary: "Delayed task result" };
  const third = { ...first, id: "run-3", summary: "Latest selected task result" };
  let release!: () => void;
  let received!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const firstRead = new Promise<void>((resolve) => {
    received = resolve;
  });
  await page.route("**/api/v1/projects/project-1/code-agent", (route) =>
    route.fulfill({ json: { items: [first, second, third] } })
  );
  await page.route("**/api/v1/projects/project-1/code-agent/run-2", async (route) => {
    received();
    await gate;
    await route.fulfill({ json: second });
  });
  await page.route("**/api/v1/projects/project-1/code-agent/run-3", (route) =>
    route.fulfill({ json: third })
  );
  try {
    await page.goto("/code-agent");
    const selector = page.getByRole("combobox", { name: "Сохранённые задачи" });
    await expect(selector).toHaveValue("run-1");
    await selector.selectOption("run-2");
    await firstRead;
    await selector.selectOption("run-3");
    await expect(page.getByText(third.summary)).toBeVisible();
    const response = page.waitForResponse((response) => response.url().endsWith("/run-2"));
    release();
    await (await response).finished();
    await expect(selector).toHaveValue("run-3");
    await expect(page.getByText(second.summary)).toHaveCount(0);
  } finally {
    release();
  }
});

test("declining native reload preserves the unsaved text without a new model or publish call", async ({
  page
}) => {
  const state = await scenario(page, false, {}, (n) =>
    n === 1 ? "export const value = 3;" : "export const value = 99;"
  );
  let creates = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/code-agent")) creates++;
  });
  await prepare(page);
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  await editor.fill("export const value = 99;");
  const dialogPromise = page.waitForEvent("dialog");
  const reload = page.evaluate(() => window.location.reload());
  const dialog = await dialogPromise;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await reload;
  await expect(editor).toHaveValue("export const value = 99;");
  await page.getByRole("button", { name: "Сохранить выбранные изменения", exact: true }).click();
  await expect(page.getByText("Правки ещё не сохранены.", { exact: false })).toHaveCount(0);
  await page.reload();
  await expect(editor).toHaveValue("export const value = 99;");
  expect(creates).toBe(1);
  expect(state.publications()).toBe(0);
});

test("the Code page GitHub link respects a declined discard", async ({ page }) => {
  await scenario(page);
  await prepare(page);
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  await editor.fill("export const value = 99;");
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("link", { name: "GitHub", exact: true }).click();
  await expect(page).toHaveURL(/\/code-agent\?project=project-1&run=run-1$/);
  await expect(editor).toHaveValue("export const value = 99;");
});

async function reloadEditedTab(page: Page) {
  page.once("dialog", async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.accept();
  });
  await page.reload();
}

async function captureEditor(page: Page, name: string) {
  const dir = process.env.KOSCODE_RECOVERY_SCREENSHOTS;
  if (!dir) return;
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode().catch(() => undefined)));
  });
  await page
    .getByLabel("Просмотр изменений", { exact: true })
    .evaluate((node) => node.scrollIntoView({ block: "start", behavior: "instant" }));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
  await page.screenshot({ path: dir + "/" + name + ".png", animations: "disabled" });
}

test("B6 restores unsaved edits, selection and raw diff on reload without grants or writes", async ({
  page
}) => {
  const state = await scenario(page);
  await prepare(page);
  const file = page.getByLabel("+ Итоговое содержимое: src/value.js");
  const other = page.getByRole("checkbox", { name: "src/unrelated.js", exact: true });
  const raw = page.getByLabel("Редактируемый unified diff", { exact: true });
  const disclosure = page.getByText("Редактировать минимальный diff", { exact: true });
  await page.getByRole("checkbox", { name: /Подтверждаю создание/ }).check();
  const invalidate = page.waitForResponse((r) => r.url().endsWith("/invalidate-review"));
  await file.fill("export const value = 87;");
  await (await invalidate).finished();
  await other.check();
  await disclosure.click();
  await raw.fill("raw pending 87");
  await captureEditor(page, "edited");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") writes.push(new URL(r.url()).pathname);
  });
  await reloadEditedTab(page);
  await expect(file).toHaveValue("export const value = 87;");
  await expect(other).toBeChecked();
  await disclosure.click();
  await expect(raw).toHaveValue("raw pending 87");
  await expect(
    page.getByRole("checkbox", { name: /Разрешаю запуск выбранной проверки/ })
  ).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Подтверждаю создание/ })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Создать черновик PR в GitHub" })).toBeDisabled();
  await captureEditor(page, "restored");
  await page.setViewportSize({ width: 390, height: 844 });
  await captureEditor(page, "restored-narrow");
  expect(writes).toEqual([]);
  expect(state.publications()).toBe(0);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Загрузить сохранённые правки" }).click();
  await expect(file).toHaveValue("export const value = 3;");
  await page.reload();
  await expect(file).toHaveValue("export const value = 3;");
  await expect(other).not.toBeChecked();
  expect(writes).toEqual([]);
});

for (const change of ["sha", "review", "snapshot"] as const) {
  test("B6 quarantines a draft after a changed " + change, async ({ page }) => {
    const state = await scenario(page);
    await prepare(page);
    const file = page.getByLabel("+ Итоговое содержимое: src/value.js");
    const invalidated = page.waitForResponse((r) => r.url().endsWith("/invalidate-review"));
    await file.fill("unsaved local code");
    await (await invalidated).finished();
    if (change === "review") state.concurrentReview();
    const latest = {
      ...state.snapshot(),
      ...(change === "sha"
        ? { base_sha: "b".repeat(40) }
        : change === "snapshot"
          ? { proposal_snapshot_digest: "d".repeat(64) }
          : {})
    };
    await page.route("**/api/v1/projects/project-1/code-agent", (route) =>
      route.fulfill({ json: { items: [latest] } })
    );
    await page.route("**/api/v1/projects/project-1/code-agent/run-1", (route) =>
      route.fulfill({ json: latest })
    );
    await reloadEditedTab(page);
    await expect(file).toHaveValue("unsaved local code");
    await expect(file).not.toBeEditable();
    await file.focus();
    await expect(file).toBeFocused();
    await file.selectText();
    expect(
      await file.evaluate(
        (el) =>
          el instanceof HTMLTextAreaElement && el.value.slice(el.selectionStart, el.selectionEnd)
      )
    ).toBe("unsaved local code");
    await expect(
      page.getByRole("button", { name: "Сохранить выбранные изменения" })
    ).toBeDisabled();
    await expect(
      page.getByRole("checkbox", { name: /Разрешаю запуск выбранной проверки/ })
    ).toBeDisabled();
    await expect(page.getByRole("checkbox", { name: /Подтверждаю создание/ })).toBeDisabled();
    await page.getByText("Сравнить с сохранённой версией").click();
    const comparison = page
      .getByRole("region", { name: "Просмотр изменений" })
      .locator("details")
      .filter({ hasText: "Основа на сервере" });
    await expect(comparison).toContainText(
      "export const value = " + (change === "review" ? "99" : "3") + ";"
    );
    if (change === "sha") {
      await expect(comparison).toContainText("b".repeat(40));
      await captureEditor(page, "conflict");
      await page.setViewportSize({ width: 390, height: 844 });
      await captureEditor(page, "conflict-narrow");
    }
    const restore = page.getByRole("button", { name: "Загрузить сохранённые правки" });
    page.once("dialog", (dialog) => dialog.dismiss());
    await restore.click();
    await expect(file).toHaveValue("unsaved local code");
    page.once("dialog", (dialog) => dialog.accept());
    await restore.click();
    await expect(file).toBeEditable();
    await expect(file).toHaveValue(
      "export const value = " + (change === "review" ? "99" : "3") + ";"
    );
    await expect(page.getByRole("button", { name: "Создать черновик PR в GitHub" })).toBeDisabled();
    expect(state.publications()).toBe(0);
    expect(state.checks()).toBe(1);
  });
}

test("B6 isolates the previous account on a live editor scope change", async ({ page }) => {
  const state = await scenario(page);
  await prepare(page);
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  const invalidated = page.waitForResponse((r) => r.url().endsWith("/invalidate-review"));
  await editor.fill("only first account");
  await (await invalidated).finished();
  const next = { ...state.snapshot(), editor_scope: "e".repeat(64) };
  await page.route("**/api/v1/projects/project-1/code-agent/run-1", (r) =>
    r.fulfill({ json: next })
  );
  const route = "**/api/v1/projects/project-1/code-agent";
  await page.route(route, (r) => r.fulfill({ json: { items: [next] } }));
  await page.getByRole("button", { name: "Обновить состояние", exact: true }).click();
  await expect(page.getByText(/Доступ к задаче изменился/)).toBeVisible();
  await expect(editor).toHaveCount(0);
  await page.reload();
  await expect(editor).toHaveValue("export const value = 3;");
  await page.unroute(route);
  await page.reload();
  await expect(editor).toHaveValue("only first account");
  expect(state.publications()).toBe(0);
});

test("B6 keeps a draft while the server temporarily omits its proposal", async ({ page }) => {
  const state = await scenario(page);
  await prepare(page);
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  const invalidated = page.waitForResponse((r) => r.url().endsWith("/invalidate-review"));
  await editor.fill("still here");
  await (await invalidated).finished();
  const transient = {
    ...state.snapshot(),
    status: "failed",
    draft: undefined,
    proposal: undefined,
    proposal_hash: undefined
  };
  await page.route("**/api/v1/projects/project-1/code-agent", (r) =>
    r.fulfill({ json: { items: [transient] } })
  );
  await reloadEditedTab(page);
  await page.getByRole("button", { name: "Обновить состояние", exact: true }).click();
  await expect(editor).toHaveValue("still here");
  await expect(editor).toBeEnabled();
});

test("B6 retains edits in a deselected file across review and reload", async ({ page }) => {
  const state = await scenario(page);
  await prepare(page);
  const check = page.getByRole("checkbox", { name: "src/unrelated.js" });
  const omitted = page.getByLabel("+ Итоговое содержимое: src/unrelated.js");
  await check.check();
  await omitted.fill("local only");
  await check.uncheck();
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  await expect(page.getByText(/Правки невыбранных файлов/)).toBeVisible();
  await reloadEditedTab(page);
  await expect(check).not.toBeChecked();
  await expect(omitted).toHaveValue("local only");
  expect(state.snapshot().draft).toMatchObject({ plan: { files: [{ path: "src/value.js" }] } });
  expect(state.publications()).toBe(0);
});

test("B6 warns about blocked tab storage and keeps the editor usable", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, "sessionStorage", {
      get() {
        throw new DOMException("storage disabled", "SecurityError");
      }
    })
  );
  await scenario(page);
  await prepare(page);
  const file = page.getByLabel("+ Итоговое содержимое: src/value.js");
  await file.fill("in memory");
  await expect(page.getByText(/Восстановление после перезагрузки недоступно/)).toBeVisible();
  await expect(file).toHaveValue("in memory");
  await expect(file).toBeEnabled();
});

test("B6 refuses another publish if a base rejection is followed by a failed read", async ({
  page
}) => {
  await scenario(page);
  await prepare(page);
  let attempts = 0;
  await page.route("**/code-agent/run-1/publish", async (route) => {
    attempts++;
    await route.fulfill({ status: 409, json: { error: { code: "GITHUB_BASE_CHANGED" } } });
  });
  await page.route("**/code-agent/run-1", (route) => route.abort("failed"));
  const approval = page.getByRole("checkbox", { name: /Подтверждаю создание/ });
  await approval.check();
  const publish = page.getByRole("button", { name: "Создать черновик PR в GitHub" });
  await publish.click();
  await expect(page.getByText(/Базовая ветка изменилась/).first()).toBeVisible();
  await expect(approval).toBeDisabled();
  await expect(publish).toBeDisabled();
  expect(attempts).toBe(1);
});

test("explicit review checkpoint survives normal reload without another generation or publication", async ({
  page
}) => {
  const state = await scenario(page, false, {}, (n) =>
    n === 1 ? "export const value = 3;" : "export const value = 99;"
  );
  let creates = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/code-agent")) creates++;
  });
  await prepare(page);
  const editor = page.getByLabel("+ Итоговое содержимое: src/value.js");
  await editor.fill("export const value = 99;");
  await page.getByRole("button", { name: "Сохранить выбранные изменения", exact: true }).click();
  await expect(page.getByText("Правки ещё не сохранены.", { exact: false })).toHaveCount(0);
  await page.reload();
  await expect(editor).toHaveValue("export const value = 99;");
  expect(creates).toBe(1);
  expect(state.publications()).toBe(0);
});

test("unapplied raw diff remains dirty after saving selected files and can be discarded explicitly", async ({
  page
}) => {
  const state = await scenario(page);
  await prepare(page);
  await page.getByText("Редактировать минимальный diff", { exact: true }).click();
  const raw = page.getByLabel("Редактируемый unified diff", { exact: true });
  await raw.fill("UNAPPLIED LOCAL PATCH");
  await page.getByRole("button", { name: "Сохранить выбранные изменения", exact: true }).click();
  await expect(page.getByText("Текст diff ещё не перенесён", { exact: false })).toBeVisible();
  page.once("dialog", (d) => d.dismiss());
  await page.getByRole("link", { name: "GitHub", exact: true }).click();
  await expect(raw).toHaveValue("UNAPPLIED LOCAL PATCH");
  await page.getByRole("button", { name: "Отменить правки diff", exact: true }).click();
  await expect(page.getByText("Текст diff ещё не перенесён", { exact: false })).toHaveCount(0);
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 3;"
  );
  await expect(page.getByRole("button", { name: "Создать черновик PR в GitHub" })).toBeDisabled();
  expect(state.checks()).toBe(1);
  expect(state.publications()).toBe(0);
});

test("an explicit saved-run link outside the latest twenty is fetched exactly without starting work", async ({
  page
}) => {
  const state = await scenario(page),
    template = state.snapshot();
  const id = "00000000-0000-4000-8000-000000000001";
  const linked = { ...template, id, task: "Точная старая задача" };
  let lookups = 0,
    posts = 0;
  page.on("request", (r) => {
    if (r.method() === "POST") posts++;
  });
  await page.route("**/api/v1/projects/*/code-agent", (route) =>
    route.fulfill({
      json: {
        items: Array.from({ length: 20 }, (_, i) => ({
          ...template,
          id: `recent-${i}`,
          task: `Недавняя ${i}`
        }))
      }
    })
  );
  await page.route(`**/api/v1/projects/project-1/code-agent/${id}`, (route) => {
    lookups++;
    return route.fulfill({ json: linked });
  });
  await page.goto(`/code-agent?project=project-1&run=${id}`);
  await expect(
    page.getByRole("heading", { name: "Точная старая задача", exact: true })
  ).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Сохранённые задачи" })).toHaveValue(id);
  expect(lookups).toBe(1);
  expect(posts).toBe(0);
  expect(state.publications()).toBe(0);
});

for (const missing of [true, false]) {
  test(`an unavailable or mismatched linked task cannot silently open the latest task: missing=${missing}`, async ({
    page
  }) => {
    const state = await scenario(page),
      template = state.snapshot();
    const id = "00000000-0000-4000-8000-000000000001";
    await page.route("**/api/v1/projects/*/code-agent", (route) =>
      route.fulfill({
        json: { items: [{ ...template, id: "recent", task: "Явно выбранная недавняя" }] }
      })
    );
    await page.route("**/api/v1/projects/project-1/code-agent/recent", (route) =>
      route.fulfill({ json: { ...template, id: "recent", task: "Явно выбранная недавняя" } })
    );
    await page.route(`**/api/v1/projects/project-1/code-agent/${id}`, (route) =>
      route.fulfill({
        status: missing ? 404 : 200,
        json: missing ? { error: { code: "RUN_NOT_FOUND" } } : template
      })
    );
    await page.goto(`/code-agent?project=project-1&run=${id}`);
    await expect(page.getByRole("alert").first()).toContainText(
      missing ? "Запрошенная задача недоступна" : "Ответ не подтверждает запрошенную задачу"
    );
    await expect(page.getByRole("region", { name: "Состояние задачи" })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Сохранённые задачи" })).toHaveValue("");
    await page.getByRole("combobox", { name: "Сохранённые задачи" }).selectOption("recent");
    await expect(
      page.getByRole("heading", { name: "Явно выбранная недавняя", exact: true })
    ).toBeVisible();
    expect(state.publications()).toBe(0);
  });
}

test("a late exact linked lookup cannot replace the selected project's task", async ({ page }) => {
  const state = await scenario(page),
    template = state.snapshot();
  const id = "00000000-0000-4000-8000-000000000001";
  let release!: () => void, arrived!: () => void, done!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const received = new Promise<void>((r) => {
    arrived = r;
  });
  const finished = new Promise<void>((r) => {
    done = r;
  });
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({
      json: {
        items: [
          { id: "project-1", title: "Первый" },
          { id: "project-2", title: "Второй" }
        ]
      }
    })
  );
  await page.route("**/api/v1/projects/*/code-agent", (route) =>
    route.fulfill({
      json: { items: [{ ...template, id: "new-task", task: "Текущая задача второго проекта" }] }
    })
  );
  await page.route(`**/api/v1/projects/project-1/code-agent/${id}`, async (route) => {
    arrived();
    try {
      await gate;
      await route.fulfill({ json: { ...template, id, task: "Старый поздний ответ" } });
    } finally {
      done();
    }
  });
  try {
    await page.goto(`/code-agent?project=project-1&run=${id}`);
    await received;
    await page.getByRole("combobox", { name: "Проект", exact: true }).selectOption("project-2");
    await expect(
      page.getByRole("heading", { name: "Текущая задача второго проекта", exact: true })
    ).toBeVisible();
  } finally {
    release();
  }
  await finished;
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  await expect(page.getByRole("combobox", { name: "Проект", exact: true })).toHaveValue(
    "project-2"
  );
  await expect(
    page.getByRole("heading", { name: "Старый поздний ответ", exact: true })
  ).toHaveCount(0);
});

for (const delayedStage of ["preview-diff", "invalidate-review"]) {
  test(`leaving a patch editor fences its late ${delayedStage} without applying files to another task`, async ({
    page
  }) => {
    const state = await scenario(page),
      template = state.snapshot();
    const second = {
      ...template,
      id: "run-2",
      task: "Вторая задача",
      proposal: [
        {
          path: "src/value.js",
          before: "export const value = 70;",
          content: "export const value = 77;"
        }
      ]
    };
    let release!: () => void,
      arrived!: () => void,
      done!: () => void,
      previews = 0;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const received = new Promise<void>((r) => {
      arrived = r;
    });
    const finished = new Promise<void>((r) => {
      done = r;
    });
    await page.route("**/api/v1/projects/*/code-agent", (route) =>
      route.fulfill({ json: { items: [template, second] } })
    );
    await page.route("**/api/v1/projects/project-1/code-agent/run-2", (route) =>
      route.fulfill({ json: second })
    );
    await page.route(`**/code-agent/run-1/${delayedStage}`, async (route) => {
      const body = route.request().postDataJSON() as { diff: string };
      arrived();
      try {
        await gate;
        await route.fulfill({
          json:
            delayedStage === "invalidate-review"
              ? template
              : {
                  files: [
                    {
                      path: "src/value.js",
                      before: "export const value = 1;",
                      content: "export const value = 3;"
                    }
                  ],
                  normalizedDiff: body.diff,
                  normalizations: [],
                  snapshotDigest: "s".repeat(64),
                  resultDigest: "r".repeat(64),
                  baseSha: "a".repeat(40)
                }
        });
      } finally {
        done();
      }
    });
    page.on("request", (r) => {
      if (r.url().endsWith("/preview-diff")) previews++;
    });
    try {
      await page.goto("/code-agent");
      await page.getByText("Редактировать минимальный diff", { exact: true }).click();
      const raw = page.getByLabel("Редактируемый unified diff", { exact: true });
      await raw.fill((await raw.inputValue()).replace("value = 2", "value = 3"));
      await page
        .getByRole("button", {
          name: "Проверить diff и перенести в выбранные изменения",
          exact: true
        })
        .click();
      await received;
      await page.getByRole("combobox", { name: "Сохранённые задачи" }).selectOption("run-2");
      await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
        "export const value = 77;"
      );
    } finally {
      release();
    }
    await finished;
    await page.evaluate(
      () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    );
    await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
      "export const value = 77;"
    );
    expect(previews).toBe(delayedStage === "preview-diff" ? 1 : 0);
    expect(state.publications()).toBe(0);
  });
}

test("an unavailable project from a link cannot fall back to another owned project's task", async ({
  page
}) => {
  const state = await scenario(page);
  // Network-boundary assertion: only API calls to a scoped Code-agent task
  // count. The document and its CSS/JS chunks also live under /code-agent but
  // are page loading, not an attempt to read another project's task.
  const scopedApiReads: Array<{ method: string; path: string; type: string }> = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (/\/api\/v1\/projects\/[^/]+\/code-agent/.test(url.pathname)) {
      scopedApiReads.push({
        method: r.method(),
        path: url.pathname + url.search,
        type: r.resourceType()
      });
    }
  });
  await page.goto(
    "/code-agent?project=unavailable-project&run=00000000-0000-4000-8000-000000000001"
  );
  await expect(page.getByRole("alert").first()).toContainText(
    "Запрошенный проект недоступен владельцу"
  );
  await expect(page.getByRole("combobox", { name: "Проект", exact: true })).toHaveValue("");
  await expect(page.getByRole("region", { name: "Состояние задачи" })).toHaveCount(0);
  // An unavailable project must not trigger ANY scoped Code-agent API request.
  expect(scopedApiReads).toEqual([]);
  expect(state.publications()).toBe(0);
});

test("model repair replaces failed proof and publishes the freshly checked diff only once", async ({
  page
}) => {
  const state = await scenario(
    page,
    "after-start",
    (check) => (check === 1 ? { status: "failed", exitCode: 1, check_type: "syntax" } : {}),
    (n) => `export const value = ${n === 1 ? 2 : 4};`,
    true
  );
  await prepare(page, true, false);
  const repair = page.getByRole("button", {
    name: "Исправить по результату проверки",
    exact: true
  });
  await expect(repair).toBeDisabled();
  expect(state.repairs()).toBe(0);
  await page
    .getByRole("checkbox", { name: "Разрешаю одну дополнительную модельную попытку", exact: false })
    .check();
  await repair.click();
  await expect(page.getByLabel("Попытка исправления", { exact: true })).toContainText(
    "Новый diff подготовлен"
  );
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 4;"
  );
  await expect(page.getByLabel("Проверка и публикация")).toHaveCount(0);
  await expect(repair).toHaveCount(0);
  await page.getByRole("button", { name: "Сохранить выбранные изменения" }).click();
  await expect(page.getByRole("button", { name: "Создать черновик PR в GitHub" })).toBeDisabled();
  await page.reload();
  await expect(page.getByLabel("Попытка исправления", { exact: true })).toContainText(
    "Попытка исправления использована"
  );
  await expect(repair).toHaveCount(0);
  expect(state.repairs()).toBe(1);
  expect(state.publications()).toBe(0);
  expect(state.checks()).toBe(1);
  await page
    .getByRole("checkbox", { name: "Разрешаю запуск выбранной проверки для этих изменений" })
    .check();
  await page.getByRole("button", { name: "Запустить проверку", exact: true }).click();
  await expect(page.getByLabel("Результат проверки")).toContainText("syntax checked");
  await page
    .getByRole("checkbox", { name: "Подтверждаю создание этой ветки", exact: false })
    .check();
  await page.getByRole("button", { name: "Создать черновик PR в GitHub" }).click({ clickCount: 2 });
  const link = page.getByRole("link", { name: "Открыть созданный PR" });
  await expect(link).toHaveAttribute("href", "https://github.com/RLM-Company/Nexus-OS/pull/1000");
  expect(state.checks()).toBe(2);
  expect(state.publications()).toBe(1);
  expect(state.reconciliations()).toBe(1);
});

test("a server without repair capability never receives the new command", async ({ page }) => {
  const state = await scenario(page, false, {
    status: "failed",
    exitCode: 1,
    check_type: "syntax"
  });
  await prepare(page);
  await expect(
    page.getByRole("button", { name: "Исправить по результату проверки", exact: true })
  ).toHaveCount(0);
  expect(state.repairs()).toBe(0);
  expect(state.publications()).toBe(0);
});

test("an old failed-check approval conflicts until the owner reloads and approves the new result", async ({
  page
}) => {
  const state = await scenario(
    page,
    false,
    { status: "failed", exitCode: 1, check_type: "syntax" },
    () => "export const value = 3;",
    true
  );
  await prepare(page);
  const approve = page.getByRole("checkbox", {
    name: "Разрешаю одну дополнительную модельную попытку",
    exact: false
  });
  const repair = page.getByRole("button", {
    name: "Исправить по результату проверки",
    exact: true
  });
  await approve.check();
  state.concurrentFailedCheck();
  const before = state.snapshot();
  await repair.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Результат проверки изменился"
  );
  expect(state.snapshot()).toEqual(before);
  expect(state.repairs()).toBe(0);
  expect(state.publications()).toBe(0);
  await page.getByRole("button", { name: "Загрузить сохранённые правки", exact: true }).click();
  await expect(
    page.getByLabel("Исправление по результату проверки", { exact: true })
  ).toContainText("node --test");
  await expect(approve).not.toBeChecked();
  await expect(repair).toBeDisabled();
  await approve.check();
  await repair.click();
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 4;"
  );
  expect(state.repairs()).toBe(1);
  expect(state.publications()).toBe(0);
});

test("legacy repair v1 capability never sends a versioned v2 command", async ({ page }) => {
  const state = await scenario(
    page,
    false,
    { status: "failed", exitCode: 1, check_type: "syntax" },
    () => "export const value = 3;",
    1
  );
  await prepare(page);
  await expect(
    page.getByRole("button", { name: "Исправить по результату проверки", exact: true })
  ).toHaveCount(0);
  expect(state.repairs()).toBe(0);
});

for (const variant of ["versioned", "legacy", "higher durable version"] as const) {
  test(`Code polling never rewinds a newer response: ${variant}`, async ({ page }, info) => {
    const state = await scenario(page);
    const initial: Record<string, unknown> = {
      ...state.snapshot(),
      status: "running",
      summary: "Initial snapshot"
    };
    if (variant === "legacy") delete initial.version;
    const olderRequest = {
      ...initial,
      ...(variant === "legacy" ? {} : { version: variant === "higher durable version" ? 5 : 2 }),
      summary: "Delayed first response"
    };
    const laterRequest = {
      ...initial,
      ...(variant === "legacy" ? {} : { version: variant === "higher durable version" ? 4 : 3 }),
      summary: "Second response already displayed"
    };
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    const mutations: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") mutations.push(new URL(request.url()).pathname);
    });
    await page.route("**/api/v1/projects/project-1/code-agent", (route) =>
      route.fulfill({ json: { items: [initial] } })
    );
    await page.route("**/api/v1/projects/project-1/code-agent/run-1", async (route) => {
      if (++reads === 1) {
        await held;
        await route.fulfill({ json: olderRequest });
      } else await route.fulfill({ json: laterRequest });
    });
    try {
      await page.goto("/code-agent");
      await expect(page.getByText(laterRequest.summary, { exact: true })).toBeVisible();
      const delayed = page.waitForResponse(
        async (response) =>
          response.url().endsWith("/code-agent/run-1") &&
          ((await response.json()) as { summary: string }).summary === olderRequest.summary
      );
      release();
      await (await delayed).finished();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      const expected =
        variant === "higher durable version" ? olderRequest.summary : laterRequest.summary;
      const result = {
        variant,
        reads,
        mutations,
        displayed: await page
          .getByRole("region", { name: "Состояние задачи" })
          .locator("p")
          .allTextContents(),
        expected,
        real_model_called: false
      };
      const { writeFileSync } = await import("node:fs");
      const path = info.outputPath("snapshot-order-readback.json");
      writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
      await info.attach("snapshot-order-readback", { path, contentType: "application/json" });
      expect(result.displayed).toContain(expected);
      expect(mutations).toEqual([]);
    } finally {
      release();
    }
  });
}

test("Code manual refresh cannot replace a newer durable version with an older snapshot", async ({
  page
}, info) => {
  const state = await scenario(page);
  const fresh = { ...state.snapshot(), version: 8, summary: "Durable version 8" };
  const stale = { ...fresh, version: 7, summary: "Stale version 7" };
  await page.route("**/api/v1/projects/project-1/code-agent", (route) =>
    route.fulfill({ json: { items: [fresh] } })
  );
  await page.route("**/api/v1/projects/project-1/code-agent/run-1", (route) =>
    route.fulfill({ json: stale })
  );
  await page.goto("/code-agent");
  await expect(page.getByText(fresh.summary, { exact: true })).toBeVisible();
  const response = page.waitForResponse((reply) => reply.url().endsWith("/code-agent/run-1"));
  await page.getByRole("button", { name: "Обновить состояние", exact: true }).click();
  await (await response).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  const result = {
    expected: fresh.summary,
    displayed: await page
      .getByRole("region", { name: "Состояние задачи" })
      .locator("p")
      .allTextContents(),
    real_model_called: false
  };
  const { writeFileSync } = await import("node:fs");
  const path = info.outputPath("manual-refresh-readback.json");
  writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
  await info.attach("manual-refresh-readback", { path, contentType: "application/json" });
  await expect(page.getByText(fresh.summary, { exact: true })).toBeVisible({ timeout: 1000 });
  await expect(
    page.getByRole("alert").filter({ hasText: "Получено устаревшее состояние задачи" })
  ).toContainText("устаревшее состояние");
});

test("Code keeps a late access refusal visible without rewinding the accepted snapshot", async ({
  page
}, info) => {
  const state = await scenario(page);
  const initial = {
    ...state.snapshot(),
    status: "running",
    version: 1,
    summary: "Initial access snapshot"
  };
  const fresh = { ...initial, version: 3, summary: "Last authorized snapshot" };
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reads = 0;
  const mutations: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") mutations.push(new URL(request.url()).pathname);
  });
  await page.route("**/api/v1/projects/project-1/code-agent", (route) =>
    route.fulfill({ json: { items: [initial] } })
  );
  await page.route("**/api/v1/projects/project-1/code-agent/run-1", async (route) => {
    if (++reads === 1) {
      await held;
      await route.fulfill({
        status: 403,
        json: { error: { code: "FORBIDDEN", message: "Доступ к задаче отозван." } }
      });
    } else await route.fulfill({ json: fresh });
  });
  try {
    await page.goto("/code-agent");
    await expect(page.getByText(fresh.summary, { exact: true })).toBeVisible();
    const refused = page.waitForResponse(
      (response) => response.url().endsWith("/code-agent/run-1") && response.status() === 403
    );
    release();
    await (await refused).finished();
    await expect(
      page.getByRole("alert").filter({ hasText: "Доступ к задаче отозван." })
    ).toBeVisible();
    await expect(page.getByText(fresh.summary, { exact: true })).toBeVisible();
    const result = {
      expected: fresh.summary,
      displayed: await page
        .getByRole("region", { name: "Состояние задачи" })
        .locator("p")
        .allTextContents(),
      access_refusal_visible: true,
      mutations,
      real_model_called: false
    };
    const { writeFileSync } = await import("node:fs");
    const path = info.outputPath("access-refusal-readback.json");
    writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
    await info.attach("access-refusal-readback", { path, contentType: "application/json" });
    expect(mutations).toEqual([]);
  } finally {
    release();
  }
});

for (const kind of ["file", "raw diff", "poll", "stale reload", "revoked reload"] as const) {
  test(`Code refresh preserves unsaved ${kind} until explicit saved-edit reload`, async ({
    page
  }, info) => {
    const state = await scenario(page);
    await prepare(page);
    const file = page.getByLabel("+ Итоговое содержимое: src/value.js");
    const local = "// 19 700 · 00123 · 2026-11-13 · кроме доставки\nexport const value = 77;";
    if (kind === "raw diff")
      await page.getByText("Редактировать минимальный diff", { exact: true }).click();
    const editor =
      kind === "raw diff" ? page.getByLabel("Редактируемый unified diff", { exact: true }) : file;
    const invalidated = page.waitForResponse((r) => r.url().endsWith("/invalidate-review"));
    await editor.fill(local);
    await (await invalidated).finished();
    if (kind === "raw diff") {
      await page
        .getByRole("button", { name: "Сохранить выбранные изменения", exact: true })
        .click();
      await expect(page.getByText("Текст diff ещё не перенесён", { exact: false })).toBeVisible();
    }
    const previous = state.snapshot();
    const remote = {
      ...previous,
      version: Number(previous.version) + 2,
      status: "proposed",
      proposal_hash: "q".repeat(64),
      draft: undefined,
      check: undefined,
      publication_token: undefined,
      summary: "Another tab saved a new proposal",
      proposal: [
        {
          path: "src/value.js",
          before: "export const value = 1;",
          content: "export const value = 44;"
        }
      ],
      proposal_diff:
        "--- a/src/value.js\n+++ b/src/value.js\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = 44;\n"
    };
    let reads = 0;
    let staleReload = false;
    let revokedReload = false;
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() !== "GET" && r.url().includes("/code-agent"))
        writes.push(new URL(r.url()).pathname);
    });
    await page.route("**/api/v1/projects/project-1/code-agent/run-1", (route) => {
      reads++;
      if (revokedReload)
        return route.fulfill({
          status: 403,
          json: { error: { code: "FORBIDDEN", message: "Доступ к задаче отозван." } }
        });
      return route.fulfill({
        json: staleReload
          ? previous
          : kind === "poll" && reads === 1
            ? { ...previous, version: Number(previous.version) + 1, status: "checking" }
            : remote
      });
    });
    const received = page.waitForResponse(
      (r) => r.url().endsWith("/code-agent/run-1") && (kind !== "poll" || reads >= 2)
    );
    await page.getByRole("button", { name: "Обновить состояние", exact: true }).click();
    await (await received).finished();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    const result = {
      kind,
      expected: local,
      displayed: await editor.inputValue(),
      reads,
      writes,
      real_model_called: false
    };
    const { writeFileSync } = await import("node:fs");
    const path = info.outputPath("unsaved-refresh-readback.json");
    writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
    await info.attach("unsaved-refresh-readback", { path, contentType: "application/json" });
    await expect(editor).toHaveValue(local, { timeout: 1000 });
    await expect(
      page.getByRole("alert").filter({ hasText: "Предложение на сервере изменилось" })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Сохранить выбранные изменения", exact: true })
    ).toBeDisabled();
    const restore = page.getByRole("button", { name: "Загрузить сохранённые правки", exact: true });
    await expect(restore).toBeEnabled();
    const before = reads;
    page.once("dialog", (d) => d.dismiss());
    await restore.click();
    await expect(editor).toHaveValue(local);
    expect(reads).toBe(before);
    if (kind === "stale reload") {
      staleReload = true;
      page.once("dialog", (d) => d.accept());
      await restore.click();
      await expect(editor).toHaveValue(local);
      await expect(
        page.getByRole("alert").filter({ hasText: "Получено устаревшее состояние задачи" })
      ).toBeVisible();
      staleReload = false;
    }
    if (kind === "revoked reload") {
      revokedReload = true;
      page.once("dialog", (d) => d.accept());
      await restore.click();
      await expect(editor).toHaveValue(local);
      await expect(
        page.getByRole("alert").filter({ hasText: "Доступ к задаче отозван" })
      ).toBeVisible();
    } else {
      page.once("dialog", (d) => d.accept());
      await restore.click();
      await expect(file).toHaveValue("export const value = 44;");
      await expect(
        page.getByRole("alert").filter({ hasText: "Предложение на сервере изменилось" })
      ).toHaveCount(0);
    }
    const recoveryPath = info.outputPath("unsaved-recovery-readback.json");
    writeFileSync(
      recoveryPath,
      JSON.stringify(
        {
          kind,
          restored: kind !== "revoked reload",
          displayed: await file.inputValue(),
          cancelled_reload_sent_read: false,
          access_refusal_visible: kind === "revoked reload",
          reads,
          writes,
          real_model_called: false
        },
        null,
        2
      ) + "\n"
    );
    await info.attach("unsaved-recovery-readback", {
      path: recoveryPath,
      contentType: "application/json"
    });
    expect(writes).toEqual([]);
    expect(state.publications()).toBe(0);
    expect(state.repairs()).toBe(0);
  });
}

test("Code refresh accepts a new proposal when the editor has no unsaved changes", async ({
  page
}) => {
  const state = await scenario(page);
  await prepare(page);
  const previous = state.snapshot();
  await page.route("**/api/v1/projects/project-1/code-agent/run-1", (route) =>
    route.fulfill({
      json: {
        ...previous,
        version: Number(previous.version) + 1,
        proposal_hash: "q".repeat(64),
        draft: undefined,
        check: undefined,
        status: "proposed",
        publication_token: undefined,
        proposal: [
          {
            path: "src/value.js",
            before: "export const value = 1;",
            content: "export const value = 44;"
          }
        ]
      }
    })
  );
  await page.getByRole("button", { name: "Обновить состояние", exact: true }).click();
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 44;"
  );
  expect(state.publications()).toBe(0);
});

test("Koscode workbench uses a project-session sidebar and real diff workspace", async ({
  page
}) => {
  await scenario(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/code-agent");
  const sidebar = page.getByRole("complementary", { name: "Рабочее пространство Koscode" });
  await expect(sidebar.getByRole("button", { name: "Проект", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Новая задача", exact: true })).toBeVisible();
  await page.getByLabel("Задача", { exact: true }).fill("Исправь неверный результат");
  await page.getByRole("button", { name: "Предложить исправление", exact: true }).click();
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toBeVisible();
  await expect(sidebar.getByRole("button", { name: /Исправь неверный результат/ })).toHaveAttribute(
    "aria-current",
    "page"
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: "../../qa/koscode-workbench-desktop.png", fullPage: true });
});

test("Koscode sidebar navigation preserves the unsaved-edit confirmation", async ({ page }) => {
  await scenario(page);
  await prepare(page);
  await page.getByLabel("+ Итоговое содержимое: src/value.js").fill("export const value = 99;");
  page.once("dialog", (dialog) => dialog.dismiss());
  await page
    .getByRole("complementary", { name: "Рабочее пространство Koscode" })
    .getByRole("link", { name: "Репозитории GitHub" })
    .click();
  await expect(page).toHaveURL(/code-agent/);
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).toHaveValue(
    "export const value = 99;"
  );
});

test("Koscode mobile navigation opens and closes without horizontal overflow", async ({ page }) => {
  await scenario(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/code-agent");
  await page.getByRole("button", { name: "Развернуть боковую панель", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "Рабочее пространство Koscode" });
  await expect(sidebar.getByRole("button", { name: "Новая задача", exact: true })).toBeVisible();
  await sidebar.getByRole("button", { name: "Скрыть навигацию Koscode" }).click();
  await expect(
    page.getByRole("button", { name: "Развернуть боковую панель", exact: true })
  ).toBeVisible();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)
  ).toBe(true);
  await page.screenshot({ path: "../../qa/koscode-workbench-mobile.png", fullPage: true });
});

test("an already-dispatched diff preview cannot overwrite local changes after a newer proposal is observed", async ({
  page
}) => {
  const state = await scenario(page);
  await prepare(page);
  const old = state.snapshot();
  let arrived!: () => void;
  let release!: () => void;
  const requested = new Promise<void>((ready) => {
    arrived = ready;
  });
  const held = new Promise<void>((ready) => {
    release = ready;
  });
  await page.route("**/code-agent/run-1/preview-diff", async (route) => {
    arrived();
    await held;
    await route.fulfill({
      json: {
        files: [
          {
            path: "src/value.js",
            before: "export const value = 1;",
            content: "export const value = 61;"
          }
        ],
        normalizedDiff: "stale preview text",
        normalizations: [],
        snapshotDigest: "s".repeat(64),
        resultDigest: "r".repeat(64),
        baseSha: "a".repeat(40)
      }
    });
  });
  await page.route("**/code-agent/run-1", (route) =>
    route.fulfill({
      json: {
        ...old,
        version: Number(old.version) + 10,
        proposal_hash: "f".repeat(64),
        status: "proposed"
      }
    })
  );
  await page.getByText("Редактировать минимальный diff", { exact: true }).click();
  const raw = page.getByLabel("Редактируемый unified diff", { exact: true });
  const localDiff = (await raw.inputValue()).replace("value = 2", "value = 61");
  await raw.fill(localDiff);
  try {
    await page
      .getByRole("button", { name: "Проверить diff и перенести в выбранные изменения" })
      .click();
    await requested;
    await page.getByRole("button", { name: "Обновить состояние", exact: true }).click();
    await expect(
      page.getByRole("alert").filter({ hasText: "Предложение на сервере изменилось" })
    ).toBeVisible();
  } finally {
    release();
  }
  await expect(
    page.getByRole("button", { name: "Проверить diff и перенести в выбранные изменения" })
  ).toBeVisible();
  await expect(raw).toHaveValue(localDiff);
  await expect(page.getByLabel("+ Итоговое содержимое: src/value.js")).not.toHaveValue(
    "export const value = 61;"
  );
});

test("switching projects asks before clearing an unsubmitted task without editor edits", async ({
  page
}) => {
  await scenario(page);
  await page.route("**/api/v1/projects", (route) =>
    route.fulfill({
      json: {
        items: [
          { id: "project-1", title: "Первый" },
          { id: "project-2", title: "Второй" }
        ]
      }
    })
  );
  await page.goto("/code-agent");
  const project = page.getByRole("combobox", { name: "Проект", exact: true });
  const task = page.getByRole("textbox", { name: "Задача", exact: true });
  await expect(project).toHaveValue("project-1");
  await task.fill("Несохранённое задание первого проекта");
  const branch = page.getByLabel("Базовая ветка", { exact: true });
  await branch.fill("feature/first-project");
  page.once("dialog", (dialog) => dialog.dismiss());
  await project.selectOption("project-2");
  await expect(project).toHaveValue("project-1");
  await expect(task).toHaveValue("Несохранённое задание первого проекта");
  await expect(branch).toHaveValue("feature/first-project");
  page.once("dialog", (dialog) => dialog.accept());
  await project.selectOption("project-2");
  await expect(project).toHaveValue("project-2");
  await expect(task).toHaveValue("");
  await expect(branch).toHaveValue("main");
});

test("keeps the active branch commit when the previous source tree arrives late", async ({
  page
}) => {
  await scenario(page);
  const oldRequested = Promise.withResolvers<void>();
  const releaseOld = Promise.withResolvers<void>();
  await page.route("**/code-agent/repository?**", async (route) => {
    const branch = new URL(route.request().url()).searchParams.get("ref");
    if (branch === "main") {
      oldRequested.resolve();
      await releaseOld.promise;
    }
    const current = branch === "feature/docs";
    await route.fulfill({
      json: {
        kind: "tree",
        repository: "RLM-Company/Nexus-OS",
        base_sha: (current ? "b" : "a").repeat(40),
        paths: [current ? "src/from-feature.js" : "src/from-main.js"],
        total_count: 1,
        next_page: null
      }
    });
  });
  await page.goto("/code-agent");
  const source = page.getByRole("region", { name: "Исходники репозитория" });
  const button = source.getByRole("button", { name: "Открыть дерево файлов" });
  const previous = page.waitForResponse((response) =>
    response.url().includes("/code-agent/repository?ref=main&")
  );
  await button.click();
  await oldRequested.promise;
  try {
    await page.getByLabel("Базовая ветка", { exact: true }).fill("feature/docs");
    await button.click();
    await expect(source.getByText("b".repeat(40), { exact: true })).toBeVisible();
    await expect(source.getByRole("button", { name: "src/from-feature.js" })).toBeVisible();
  } finally {
    releaseOld.resolve();
  }
  await previous;
  await expect(source.getByRole("button", { name: "src/from-main.js" })).toHaveCount(0);
  await expect(source.getByText("b".repeat(40), { exact: true })).toBeVisible();
});

test("replays the real temporary Git fixture from Koscode", async ({ page }) => {
  const fixture = process.env.KOSCODE_UI_FIXTURE;
  const project = process.env.KOSCODE_UI_PROJECT;
  test.skip(!fixture || !project, "Requires the local Git and executor fixture");
  test.setTimeout(60_000);
  const target = new URL(fixture!);
  expect(target.hostname).toBe("127.0.0.1");
  const path = `/api/v1/projects/${project}/code-agent`;
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/projects")
      return route.fulfill({
        json: { items: [{ id: project, title: "Тестовый Git" }] }
      });
    if (url.pathname === "/api/v1/github/status")
      return route.fulfill({
        json: {
          configured: true,
          repository: "fixture-owner/koscode-synthetic",
          default_branch: "main"
        }
      });
    if (url.pathname === path || url.pathname.startsWith(path + "/")) {
      const response = await route.fetch({ url: new URL(url.pathname + url.search, target).href });
      return route.fulfill({ response });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto("/code-agent?project=" + project);
  await page
    .getByLabel("Задача", { exact: true })
    .fill("Исправь сложение и сохрани контрольный тест");
  const sources = page.getByRole("region", { name: "Исходники репозитория" });
  await sources.getByRole("button", { name: "Открыть дерево файлов" }).click();
  await sources.getByLabel("Поиск по пути").fill("src/add");
  await sources.getByRole("button", { name: "Найти файлы" }).click();
  await expect(sources.getByText("Файлов в выборке: 2. Страница 1.")).toBeVisible();
  for (const [file, text] of [
    ["src/add.mjs", "a - b"],
    ["src/add.test.mjs", "baseline sum must be five"]
  ] as const) {
    await sources.getByRole("button", { name: file, exact: true }).click();
    await expect(sources.getByLabel("Содержимое файла")).toContainText(text);
    await sources.getByRole("button", { name: "Добавить файл к задаче" }).click();
  }
  await expect(page.getByLabel("Файлы для чтения", { exact: false })).toHaveValue(
    "src/add.mjs\nsrc/add.test.mjs"
  );
  await page.getByRole("button", { name: "Предложить исправление", exact: true }).click();
  const review = page.getByRole("button", { name: "Сохранить выбранные изменения", exact: true });
  await page.getByRole("checkbox", { name: "draft-note.md", exact: true }).uncheck();
  const testEditor = page
    .getByRole("article")
    .filter({ has: page.getByRole("checkbox", { name: "src/add.test.mjs", exact: true }) })
    .getByRole("textbox");
  const localEdit = (await testEditor.inputValue()) + "// Reviewed in the Koscode editor.\n";
  await testEditor.fill(localEdit);
  await reloadEditedTab(page);
  await expect(testEditor).toHaveValue(localEdit);
  await expect(
    page.getByRole("checkbox", { name: "draft-note.md", exact: true })
  ).not.toBeChecked();
  await review.click();
  const checks = page.getByRole("region", { name: "Проверка и публикация" });
  await checks.getByRole("combobox", { name: "Проверка" }).selectOption("node-test");
  await checks.getByRole("checkbox", { name: /Разрешаю запуск выбранной проверки/ }).check();
  await checks.getByRole("button", { name: "Запустить проверку", exact: true }).click();
  await expect(checks.getByLabel("Результат проверки")).toContainText("baseline sum must be five");
  await checks
    .getByRole("checkbox", { name: /Разрешаю одну дополнительную модельную попытку/ })
    .check();
  await checks
    .getByRole("button", { name: "Исправить по результату проверки", exact: true })
    .click();
  await expect(
    page.getByText("Correct the off-by-one error from the observed failure", { exact: true })
  ).toBeVisible();
  await review.click();
  await expect(checks.getByLabel("Результат проверки")).toContainText("Успешно");
  await page.reload();
  const history = page.getByRole("region", { name: "История проверок" });
  await expect(history.getByText(/node-test · exit 1/)).toBeVisible();
  await expect(history.getByText(/node-test · exit 0/)).toBeVisible();
  await checks.getByRole("checkbox", { name: /Подтверждаю создание/ }).check();
  await checks.getByRole("button", { name: "Создать черновик PR в GitHub" }).click();
  const result = page.getByRole("link", { name: /Открыть созданный PR/ });
  await expect(result).toHaveAttribute("href", /\/pull\/1$/);
  await page.reload();
  await expect(result).toHaveAttribute("href", /\/pull\/1$/);
});
