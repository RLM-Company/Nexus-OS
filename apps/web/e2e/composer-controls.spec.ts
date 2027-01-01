import { expect, test, type Page } from "@playwright/test";

async function speechFixture(
  page: Page,
  delay = 50,
  phrases = ["Помоги составить план на завтра"],
  controlledPlayback = false,
  localRussian = false
) {
  await page.addInitScript(
    ({ delay, phrases, controlledPlayback, localRussian }) => {
      const browser = window as unknown as { voiceSpoken: string[]; voiceStarted: number };
      browser.voiceSpoken = [];
      browser.voiceStarted = 0;
      Reflect.set(window, "voiceFinished", 0);
      class Recognition {
        lang = "";
        continuous = false;
        interimResults = false;
        onresult: ((event: unknown) => void) | null = null;
        onerror = null;
        onend: (() => void) | null = null;
        onspeechend: (() => void) | null = null;
        start() {
          const phrase = phrases[browser.voiceStarted++] ?? phrases[0];
          Reflect.set(window, "voiceRecognitionLanguage", this.lang);
          setTimeout(() => {
            this.onspeechend?.();
            // Deliberately deliver twice, even after stop, to verify deduplication/closing guards.
            this.onresult?.({
              resultIndex: 0,
              results: [[{ transcript: phrase }]]
            });
            this.onresult?.({
              resultIndex: 0,
              results: [[{ transcript: phrase }]]
            });
            this.onend?.();
          }, delay);
        }
        stop() {
          this.onend?.();
        }
        abort() {
          this.onend?.();
        }
      }
      Object.defineProperty(window, "SpeechRecognition", {
        configurable: true,
        value: Recognition
      });
      Object.defineProperty(window, "SpeechSynthesisUtterance", {
        configurable: true,
        value: class {
          constructor(public text: string) {}
        }
      });
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: {
          cancel() {},
          getVoices: () =>
            localRussian
              ? [
                  { voiceURI: "remote-ru", name: "Remote", lang: "ru-RU", localService: false },
                  { voiceURI: "fixture-local-ru", name: "Local", lang: "ru-RU", localService: true }
                ]
              : [],
          speak(utterance: {
            text: string;
            voice?: { voiceURI: string };
            onstart?: () => void;
            onend?: () => void;
          }) {
            browser.voiceSpoken.push(utterance.text);
            Reflect.set(window, "voicePlaybackChoice", utterance.voice?.voiceURI);
            utterance.onstart?.();
            const finish = () => {
              Reflect.set(
                window,
                "voiceFinished",
                Number(Reflect.get(window, "voiceFinished")) + 1
              );
              utterance.onend?.();
            };
            if (controlledPlayback) {
              if (Reflect.has(window, "finishSpeech")) throw Error("Overlapping playback");
              Reflect.set(window, "finishSpeech", () => {
                Reflect.deleteProperty(window, "finishSpeech");
                finish();
              });
            } else setTimeout(finish, 900);
          }
        }
      });
    },
    { delay, phrases, controlledPlayback, localRussian }
  );
}

test("voice recovery is visible in an active call, verifies access and never replays a lost phrase", async ({
  page
}) => {
  await speechFixture(page, 700, ["Не отправлять потерянную фразу", "открой настройки"]);
  let posts = 0;
  let checks = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/chats/.test(request.url())) posts++;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Голосовой помощник" });
  await dialog.getByRole("button", { name: "Позвонить помощнику" }).click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "voiceStarted") as number))
    .toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  const recover = dialog.getByRole("button", { name: "Проверить и восстановить связь" });
  await expect(recover).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Включить микрофон" })).toBeDisabled();
  await page.route("**/api/v1/personal-settings", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    checks++;
    if (checks === 1) return route.fulfill({ status: 401, json: { error: "UNAUTHENTICATED" } });
    return route.continue();
  });
  await recover.click();
  await expect(dialog.getByText(/Соединение не подтверждено/)).toBeVisible();
  await expect(recover).toBeVisible();
  await recover.click();
  await expect(dialog.getByText(/Соединение проверено, состояние чата обновлено/)).toBeVisible();
  await expect(recover).toHaveCount(0);
  // The stale recognition callback deliberately arrives after the successful check.
  await page.waitForTimeout(800);
  expect(posts).toBe(0);
  expect(checks).toBe(2);
  expect(await page.evaluate(() => Reflect.get(window, "voiceStarted") as number)).toBe(1);
  await expect(dialog.getByRole("button", { name: "Включить микрофон" })).toBeEnabled();
});

test("voice send failure requires an authenticated check, including when submit handles the rejection", async ({
  page
}) => {
  await speechFixture(page, 25);
  let posts = 0;
  await page.route("**/api/v1/chats", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts++;
    return route.fulfill({ status: 503, json: { error: "UNAVAILABLE" } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Голосовой помощник" });
  await dialog.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "Проверить и восстановить связь" })
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Говорить", exact: true })).toHaveCount(0);
  expect(posts).toBe(1);
  await dialog.getByRole("button", { name: "Проверить и восстановить связь" }).click();
  await expect(dialog.getByText(/Соединение проверено/)).toBeVisible();
  expect(posts).toBe(1);
});

test("composer order, hidden Relay/search, top-right settings and mobile fit", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  const composer = page.locator(".composer");
  await expect(composer.getByRole("switch")).toHaveCount(0);
  await expect(composer.locator(".web-search-panel")).toHaveCount(0);
  await expect(page.locator(".topbar").getByLabel("Настройки чата", { exact: true })).toBeVisible();
  const model = await page.getByLabel("Выбор модели").boundingBox();
  const mic = await page.getByLabel("Голосовой ввод", { exact: true }).boundingBox();
  const send = await page
    .getByRole("button", { name: "Открыть голосового помощника", exact: true })
    .boundingBox();
  expect(model!.x + model!.width).toBeLessThan(mic!.x);
  expect(mic!.x + mic!.width).toBeLessThanOrEqual(send!.x + 4);
  await page.getByLabel("Настройки чата", { exact: true }).click();
  await expect(page.getByRole("switch", { name: /English Relay/ })).toBeVisible();
  await page.getByLabel("Настройки чата", { exact: true }).press("Escape");
  await expect(page.getByRole("switch", { name: /English Relay/ })).not.toBeVisible();
  await page.screenshot({ path: "../../qa/kosmora-composer-revised-desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByLabel("Настройки чата", { exact: true }).click();
  const panel = await page.getByText("Настройки чата", { exact: true }).boundingBox();
  expect(panel!.x).toBeGreaterThanOrEqual(0);
  await page.getByLabel("Настройки чата", { exact: true }).press("Escape");
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  const voicePanel = await page.locator("[data-voice-panel]").boundingBox();
  expect(voicePanel!.x).toBeGreaterThanOrEqual(0);
  expect(voicePanel!.x + voicePanel!.width).toBeLessThanOrEqual(390);
  await page.getByLabel("Голосовой ввод", { exact: true }).press("Escape");
  await page.screenshot({ path: "../../qa/kosmora-composer-revised-mobile.png", fullPage: true });
});

test("empty composer opens assistant without recording or submitting", async ({ page }) => {
  await speechFixture(page);
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/(chats|projects)(?:[/?]|$)/.test(request.url()))
      posts++;
  });
  await page.goto("/");
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  const voice = page.getByRole("button", { name: "Открыть голосового помощника", exact: true });
  await expect(voice).toBeEnabled();
  await voice.click();
  await expect(page.getByRole("dialog", { name: "Голосовой помощник" })).toBeVisible();
  expect(
    await page.evaluate(() => (window as unknown as { voiceStarted: number }).voiceStarted)
  ).toBe(0);
  expect(posts).toBe(0);
  await page.getByRole("button", { name: "Вернуться в чат" }).click();
  await page.getByLabel("Сообщение Kosmora").fill("Текст меняет основную кнопку");
  await expect(page.getByRole("button", { name: "Отправить", exact: true })).toBeEnabled();
});

test("speech turn sends once, names the real chat and speaks only its new answer", async ({
  page
}) => {
  await speechFixture(page);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/chats/.test(request.url()))
      posts.push(request.url());
  });
  await page.goto("/");
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  await page.getByLabel("Настройки чата", { exact: true }).click();
  await page.getByRole("button", { name: "Голосовой помощник", exact: true }).click();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { voiceSpoken: string[] }).voiceSpoken.length)
    )
    .toBe(1);
  expect(posts).toHaveLength(1);
  await expect(page.locator(".topbar h1")).toHaveText("Помоги составить план на завтра");
  await page.getByRole("button", { name: "Вернуться в чат" }).click();
  await expect(page).toHaveURL(/\?chat=/);
  await page.reload();
  await expect(page.locator(".topbar h1")).toHaveText("Помоги составить план на завтра");
});

test("in-app call takes turns, mutes the microphone and ends without a late chat write", async ({
  page
}) => {
  await speechFixture(
    page,
    80,
    ["Помоги составить план на завтра", "Уточни первый шаг в плане", "Сформулируй итог"],
    true
  );
  // Complete each synthetic utterance only after the intended user action.
  const finishSpeech = () =>
    page.evaluate(() => (window as unknown as { finishSpeech(): void }).finishSpeech());
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/chats/.test(request.url())) posts++;
  });
  const count = (key: string) => page.evaluate((name) => Number(Reflect.get(window, name)), key);
  const spoken = () => page.evaluate(() => (Reflect.get(window, "voiceSpoken") as string[]).length);
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Голосовой помощник" });
  await dialog.getByRole("button", { name: "Позвонить помощнику" }).click();
  await expect.poll(spoken).toBe(1);
  expect(await count("voiceStarted")).toBe(1);
  await finishSpeech();
  await expect.poll(spoken).toBe(2);
  expect(posts).toBe(2);
  await dialog.getByRole("button", { name: "Выключить микрофон" }).click();
  await finishSpeech();
  await expect.poll(() => count("voiceFinished")).toBe(2);
  await expect(dialog.getByText("Микрофон выключен", { exact: true })).toBeVisible();
  expect(await count("voiceStarted")).toBe(2);
  await dialog.getByRole("button", { name: "Включить микрофон" }).click();
  await expect.poll(spoken).toBe(3);
  await dialog.getByRole("button", { name: "Завершить звонок" }).click();
  await expect(dialog.getByText("Звонок завершён.", { exact: true })).toBeVisible();
  await finishSpeech();
  await expect.poll(() => count("voiceFinished")).toBe(3);
  expect(await count("voiceStarted")).toBe(3);
  expect(posts).toBe(3);
  await dialog.getByRole("button", { name: "Вернуться в чат" }).click();
  await expect(page).toHaveURL(/\?chat=/);
  await page.reload();
  await expect(page.getByText("Сформулируй итог", { exact: true })).toBeVisible();
});

test("hanging up suppresses a late spoken answer and keeps the accepted chat turn", async ({
  page
}) => {
  const prompt = "Подготовь план проверки звонка";
  await speechFixture(page, 25, [prompt]);
  let release!: () => void;
  const delivery = new Promise<void>((resolve) => {
    release = resolve;
  });
  let posts = 0;
  await page.route("**/api/v1/chats**", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts++;
    const response = await route.fetch();
    await delivery;
    await route.fulfill({ response });
  });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Голосовой помощник" });
    await dialog.getByRole("button", { name: "Позвонить помощнику" }).click();
    await expect.poll(() => posts).toBe(1);
    await dialog.getByRole("button", { name: "Завершить звонок" }).click();
    release();
    await expect(page.locator(".topbar h1")).toHaveText(prompt);
    await expect(dialog.getByRole("button", { name: "Повторить ответ" })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => (Reflect.get(window, "voiceSpoken") as string[]).length))
      .toBe(0);
    expect(await page.evaluate(() => Reflect.get(window, "voiceStarted") as number)).toBe(1);
  } finally {
    release();
  }
});

test("closing a recording suppresses late recognition and keeps an existing draft", async ({
  page
}) => {
  await speechFixture(page, 500);
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/(chats|projects)(?:[/?]|$)/.test(request.url()))
      posts++;
  });
  await page.goto("/");
  await expect(page.getByLabel("Сообщение Kosmora")).toBeEnabled();
  await page.getByLabel("Открыть голосового помощника", { exact: true }).click();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  await page.getByRole("button", { name: "Вернуться в чат" }).click();
  await page.getByLabel("Сообщение Kosmora").fill("Мой сохранённый черновик");
  await page.getByLabel("Настройки чата", { exact: true }).click();
  await page.getByRole("button", { name: "Голосовой помощник", exact: true }).click();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Фраза сохранена в диалоге" })
  ).toBeVisible();
  await page.getByRole("button", { name: "Вернуться в чат" }).click();
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Мой сохранённый черновик");
  await page.waitForTimeout(600);
  expect(posts).toBe(0);
});

test("dictation requests microphone access and inserts a deduplicated draft", async ({ page }) => {
  await speechFixture(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async (options: MediaStreamConstraints) => {
          if (!options.audio) throw new Error("Microphone permission not requested");
          return Promise.resolve(new MediaStream());
        }
      }
    });
  });
  await page.goto("/");
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  await expect(page.getByLabel("Сообщение Kosmora")).toHaveValue("Помоги составить план на завтра");
  await page.getByLabel("Голосовой ввод", { exact: true }).press("Escape");
  const corrected = "Уточни план на следующее утро";
  await page.getByLabel("Сообщение Kosmora").fill(corrected);
  await page.getByRole("button", { name: "Отправить", exact: true }).click();
  await expect(page).toHaveURL(/\?chat=/);
  await page.reload();
  await expect(page.locator(".topbar h1")).toHaveText(corrected);
});

test("dictation previews interim speech and fences results across pause and resume", async ({
  page
}) => {
  await page.addInitScript(() => {
    class Recognition {
      interimResults = false;
      onresult: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        sessions.push(this);
      }
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }
    const sessions: Recognition[] = [];
    Reflect.set(window, "SpeechRecognition", Recognition);
    Reflect.set(window, "dictationFixture", {
      emit(session: number, transcript: string, isFinal: boolean) {
        const recognition = sessions[session];
        if (!recognition || (!isFinal && !recognition.interimResults)) return;
        recognition.onresult?.({
          resultIndex: 0,
          results: [Object.assign([{ transcript }], { isFinal })]
        });
      }
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(new MediaStream()) }
    });
  });
  const emit = (session: number, text: string, final: boolean) =>
    page.evaluate(
      ([session, text, final]) =>
        (
          Reflect.get(window, "dictationFixture") as {
            emit(session: number, text: string, final: boolean): void;
          }
        ).emit(session, text, final),
      [session, text, final] as const
    );
  await page.goto("/");
  const editor = page.getByLabel("Сообщение Kosmora");
  await editor.fill("Черновик.");
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  await expect(page.getByRole("status")).toContainText("Слушаю");
  await emit(0, "промежуточный текст", false);
  await expect(page.getByLabel("Предварительный текст")).toHaveText("промежуточный текст");
  await expect(editor).toHaveValue("Черновик.");
  await emit(0, "Первое предложение.", true);
  await expect(editor).toHaveValue("Черновик. Первое предложение.");
  await expect(page.getByLabel("Предварительный текст")).toHaveCount(0);

  await page.getByRole("button", { name: "Пауза диктовки" }).click();
  await expect(page.getByRole("status")).toContainText("Диктовка на паузе");
  await page.getByRole("button", { name: "Продолжить диктовку" }).click();
  await expect(page.getByRole("status")).toContainText("Слушаю");
  await emit(0, "Запоздалый результат.", true);
  await emit(1, "Второе предложение.", true);
  await emit(1, "Повтор результата.", true);
  await expect(editor).toHaveValue("Черновик. Первое предложение. Второе предложение.");
  await page.getByRole("button", { name: "Остановить диктовку" }).click();
  await expect(page.getByRole("status")).toContainText("Диктовка остановлена");
});

test("project dictation recovers from microphone errors and stays in its project draft", async ({
  page,
  request
}) => {
  const response = await request.post("/api/v1/projects", {
    data: {
      initial_message: "Проект для диктовки",
      client_message_id: crypto.randomUUID()
    }
  });
  expect(response.status()).toBe(201);
  const { project } = (await response.json()) as { project: { id: string; title: string } };
  await speechFixture(page);
  await page.addInitScript(() => {
    let attempts = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async ({ audio }: MediaStreamConstraints) => {
          if (!audio) throw new Error("Microphone permission not requested");
          attempts++;
          if (attempts === 1) throw new DOMException("Permission denied", "NotAllowedError");
          if (attempts === 2) throw new DOMException("No microphone", "NotFoundError");
          return Promise.resolve(new MediaStream());
        }
      }
    });
  });

  await page.goto("/");
  const sidebar = page.locator(".sidebar");
  const openProjectChat = async () => {
    await sidebar
      .getByRole("button")
      .filter({ has: page.locator(`[id="pin-project-${project.id}"]`) })
      .click();
    await sidebar
      .getByLabel(`Чаты проекта ${project.title}`)
      .getByRole("button", { name: /Новый чат в проекте/ })
      .click();
  };
  await openProjectChat();
  const editor = page.getByLabel("Сообщение Kosmora");
  const draft = "Черновик проекта.";
  await editor.fill(draft);
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  await expect(page.getByRole("status")).toContainText("Разрешите доступ к микрофону");
  await expect(editor).toHaveValue(draft);
  const retry = page.getByRole("button", { name: "Повторить диктовку" });
  await retry.click();
  await expect(page.getByRole("status")).toContainText("Микрофон недоступен");
  await expect(editor).toHaveValue(draft);
  expect(await page.evaluate(() => Reflect.get(window, "voiceStarted") as number)).toBe(0);
  await retry.click();
  const dictated = `${draft} Помоги составить план на завтра`;
  await expect(editor).toHaveValue(dictated);
  await expect(page.getByRole("status")).toContainText("Текст добавлен в черновик");

  await page.reload();
  await expect(editor).toHaveValue("");
  await openProjectChat();
  await expect(editor).toHaveValue(dictated);
});

test("dictation stops explicitly and retries after a recognition error", async ({ page }) => {
  await page.addInitScript(() => {
    const state = window as unknown as { dictationAttempts: number };
    state.dictationAttempts = 0;
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async (options: MediaStreamConstraints) => {
          if (!options.audio) throw new Error("Microphone permission not requested");
          return Promise.resolve(new MediaStream());
        }
      }
    });
    class Recognition {
      lang = "ru-RU";
      continuous = true;
      interimResults = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        state.dictationAttempts++;
        if (state.dictationAttempts === 1) {
          // Первый запуск: браузер не распознал речь.
          setTimeout(() => this.onerror?.({ error: "no-speech" }), 30);
          return;
        }
        setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [[{ transcript: "Помоги составить план на завтра" }]]
          });
          this.onend?.();
        }, 30);
      }
      stop() {
        this.onend?.();
      }
      abort() {
        this.onend?.();
      }
    }
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: Recognition
    });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: class {
        constructor(public text: string) {}
      }
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: { cancel() {}, speak() {} }
    });
  });
  await page.goto("/");
  const editor = page.getByLabel("Сообщение Kosmora");
  await expect(editor).toBeEnabled();
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  await expect(page.getByRole("status")).toContainText("Речь не распознана");
  const retry = page.getByRole("button", { name: "Повторить диктовку" });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(editor).toHaveValue("Помоги составить план на завтра");
  await expect(page.getByRole("status")).toContainText("Текст добавлен в черновик");
});

test("dictation can be stopped explicitly without losing the draft", async ({ page }) => {
  await speechFixture(page, 800);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: async (options: MediaStreamConstraints) =>
          options.audio ? new MediaStream() : Promise.reject(new Error("No audio requested"))
      }
    });
  });
  await page.goto("/");
  const editor = page.getByLabel("Сообщение Kosmora");
  await expect(editor).toBeEnabled();
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  const stop = page.getByRole("button", { name: "Остановить диктовку" });
  await expect(stop).toBeEnabled();
  await stop.click();
  await expect(page.getByRole("status")).toContainText("Диктовка остановлена");
  await expect(page.getByRole("button", { name: "Диктовать в браузере" })).toBeEnabled();
  await expect(editor).toHaveValue("");
});

test("composer opens Deep Research inside the workspace", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Добавить в чат" }).click();
  const actions = page.locator(".attachment-actions");
  await expect(actions.getByRole("button", { name: "Прикрепить фото" })).toBeVisible();
  await expect(actions.getByRole("button", { name: "Прикрепить файл" })).toBeVisible();
  await actions.getByRole("button", { name: "Deep Research" }).click();
  await expect(page).toHaveURL(/\?surface=research/);
  await page.getByRole("button", { name: "Рабочая область", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Глубокий поиск" })).toBeVisible();
});

for (const { surface, action, field } of [
  { surface: "images", action: "Создать изображение", field: "Описание изображения" },
  { surface: "video", action: "Создать видео", field: "Описание сцены" }
]) {
  test(`composer opens ${surface} in Studio and preserves the chat draft`, async ({
    page,
    request
  }) => {
    const created = await request.post("/api/v1/chats", {
      data: {
        initial_message: `Черновик для Studio (${surface})`,
        client_message_id: crypto.randomUUID()
      }
    });
    expect(created.status()).toBe(201);
    const { chat, run_id } = (await created.json()) as {
      chat: { id: string; title: string };
      run_id: string;
    };
    expect((await request.post(`/api/v1/chat-runs/${run_id}/cancel`)).ok()).toBe(true);

    const mediaWrites: string[] = [];
    await page.route("**/api/v1/media/**", (route) => {
      const outgoing = route.request();
      if (outgoing.method() !== "POST") return route.continue();
      mediaWrites.push(new URL(outgoing.url()).pathname);
      return route.abort();
    });
    await page.goto(`/?chat=${chat.id}`);
    const editor = page.getByLabel("Сообщение Kosmora");
    const draft = "Сохранить этот черновик до возвращения.";
    await editor.fill(draft);
    await page.getByLabel("Текстовые файлы и код").setInputFiles({
      name: "studio-note.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Материалы для чата")
    });
    const attachments = page.getByRole("list", { name: "Прикреплённые файлы" });
    await expect(attachments).toContainText("studio-note.txt");

    await page.getByRole("button", { name: "Добавить в чат" }).click();
    await page.locator(".attachment-actions").getByRole("button", { name: action }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]surface=${surface}(?:&|$)`));
    await expect(page.getByLabel(field, { exact: true })).toBeVisible();
    const sidebar = page.locator(".sidebar");
    await expect(sidebar).toBeVisible();
    await sidebar
      .getByRole("button")
      .filter({ has: page.locator(`[id="pin-chat-${chat.id}"]`) })
      .click();

    await expect(page).toHaveURL(new RegExp(`[?&]chat=${chat.id}(?:&|$)`));
    await expect(page).not.toHaveURL(/[?&]surface=/);
    await expect(editor).toHaveValue(draft);
    await expect(attachments).toContainText("studio-note.txt");
    expect(mediaWrites).toEqual([]);
  });
}

test("local voice navigation never posts a chat request", async ({ page }) => {
  await speechFixture(page, 30, ["открой настройки"]);
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /api\/v1\/(chats|projects)/.test(request.url())) posts++;
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect(page).toHaveURL(/surface=settings/);
  expect(posts).toBe(0);
});

test("cancelled microphone permission releases a late stream without starting recognition", async ({
  page
}) => {
  await speechFixture(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      value: {
        getUserMedia: () =>
          new Promise((resolve) => {
            Object.defineProperty(window, "allowLateMicrophone", {
              value: () =>
                resolve({
                  getTracks: () => [
                    {
                      stop: () => Object.defineProperty(window, "lateTrackStopped", { value: true })
                    }
                  ]
                })
            });
          })
      },
      configurable: true
    });
  });
  await page.goto("/");
  const editor = page.getByLabel("Сообщение Kosmora");
  await editor.fill("Сохранить этот текст");
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  await expect(page.getByText("Ожидаю разрешения на доступ к микрофону…")).toBeVisible();
  await page.getByRole("button", { name: "Отменить диктовку" }).click();
  await page.evaluate(() => (Reflect.get(window, "allowLateMicrophone") as () => void)());
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "lateTrackStopped") as boolean))
    .toBe(true);
  expect(await page.evaluate(() => Reflect.get(window, "voiceStarted") as number)).toBe(0);
  await expect(editor).toHaveValue("Сохранить этот текст");
});

test("interrupts playback before listening for a second turn", async ({ page }) => {
  await speechFixture(page, 30, ["Составь короткий план", "тихо"], true);
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  const interrupt = page.getByRole("button", { name: "Прервать и говорить" });
  await expect(interrupt).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "voiceStarted") as number)).toBe(1);
  await expect(page.getByLabel("Задержка голосового ответа")).toContainText(
    /распознавание \d+ мс/i
  );
  await interrupt.click();
  // A late end event must not start another turn after interruption.
  await page.evaluate(() => (window as unknown as { finishSpeech(): void }).finishSpeech());
  await expect(page.getByText("Озвучивание остановлено.")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "voiceStarted") as number)).toBe(2);
  expect(await page.evaluate(() => (Reflect.get(window, "voiceSpoken") as string[]).length)).toBe(
    1
  );
});

test("does not claim Windows dictation through Chromium feature detection alone", async ({
  page
}) => {
  await speechFixture(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, "kosmoraDesktopDraft", { value: {} });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  await expect(page.getByText("В этой оболочке распознавание речи недоступно.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Говорить", exact: true })).toBeDisabled();
});

test("confirms an edited voice Work task and stops the exact execution", async ({
  page,
  request
}) => {
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Голосовой проект", client_project_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  const path = "/api/v1/projects/" + project.id + "/work";
  await speechFixture(page, 25, ["поставь задачу подготовить тестовый отчёт", "стоп"]);
  await page.goto("/?project=" + project.id);
  await expect(page.getByRole("heading", { name: "Голосовой проект" })).toBeVisible();
  await page.getByLabel("Настройки чата", { exact: true }).click();
  await page.getByRole("button", { name: "Голосовой помощник", exact: true }).click();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  const task = page.getByRole("region", { name: "Подтверждение голосовой задачи" });
  await expect(task).toBeVisible();
  expect(await (await request.get(path)).json()).toEqual({ items: [] });
  const corrected = "Подготовить уточнённый отчёт о смене сырья";
  await task.getByLabel("Поручение Koswork").fill(corrected);
  const start = page.waitForResponse(
    (response) => response.url().endsWith(path) && response.request().method() === "POST"
  );
  await task.getByRole("button", { name: "Поставить задачу" }).click();
  const response = await start;
  expect(response.status()).toBe(201);
  const work = (await response.json()) as { id: string; request: { goal: string } };
  expect(work.request.goal).toBe(corrected);
  await expect(page.getByText(/Задача Koswork создана/)).toBeVisible();
  const controlPath = path + "/" + work.id + "/control";
  const conflicts: string[] = [];
  await page.route("**" + controlPath, async (route) => {
    if (conflicts.length) return route.continue();
    const body = route.request().postDataJSON() as { version: number };
    const stale = await route.fetch({ postData: { ...body, version: body.version + 1000 } });
    conflicts.push(((await stale.json()) as { error: string }).error);
    await route.fulfill({ response: stale });
  });
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect(page.getByText("Задача Koswork остановлена.")).toBeVisible();
  expect(conflicts).toEqual(["STALE_EXECUTION"]);
  expect(await (await request.get(path + "/" + work.id)).json()).toMatchObject({
    id: work.id,
    status: "cancelled",
    request: { goal: corrected }
  });
});

test("records a synthetic meeting role, revocation and linked outcomes", async ({
  page,
  request
}) => {
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Тест связи встречи и Stars", client_project_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  await page.goto("/?project=" + project.id);
  await expect(page.locator("#workspace-title")).toHaveText("Тест связи встречи и Stars");
  await page.getByLabel("Настройки чата", { exact: true }).click();
  await page.getByRole("button", { name: "Голосовой помощник", exact: true }).click();
  const meeting = page.getByRole("region", { name: "Тестовый созвон с агентом" });
  await expect(meeting).toContainText("Синтетический созвон");
  await meeting.getByLabel("Участвовать голосом").check();
  await meeting.getByRole("button", { name: "Начать тестовую встречу" }).click();
  await expect(meeting.getByLabel("Участвовать голосом")).toBeChecked();
  await meeting.getByLabel("Участвовать голосом").click();
  await expect(meeting.getByLabel("Участвовать голосом")).not.toBeChecked();
  await meeting.getByLabel("Реплика владельца встречи").fill("Сверить цену до пятницы");
  await meeting.getByRole("button", { name: "Записать реплику" }).click();
  await meeting.getByLabel("Фрагмент для итога").selectOption("0");
  await meeting.getByLabel("Текст итога").fill("Пятница — срок сверки цены");
  await meeting.getByRole("button", { name: "Сохранить решение" }).click();
  const decisions = meeting.getByRole("list", { name: "Решения встречи" });
  await expect(decisions).toContainText("Пятница — срок сверки цены");
  const anchor = (await decisions.getByRole("link", { name: "Фрагмент 1" }).getAttribute("href"))!;
  await expect(page.locator(anchor)).toContainText("Сверить цену до пятницы");
  const meetingId = anchor.replace(/^#/, "").replace(/-fragment-1$/, "");
  let savedQuestions = 0;
  await page.route(`**/api/v1/meetings/${meetingId}/events`, async (route) => {
    if ((route.request().postDataJSON() as { type: string }).type !== "question")
      return route.fallback();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    savedQuestions++;
    await route.abort("connectionreset");
  });
  await meeting.getByLabel("Текст итога").fill("Какая версия сметы актуальна?");
  await meeting.getByRole("button", { name: "Сохранить вопрос" }).click();
  await expect(meeting.getByRole("alert")).toContainText("Ответ на действие потерян");
  const questions = meeting.getByRole("list", { name: "Вопросы встречи" });
  await expect(questions.getByRole("listitem")).toHaveCount(1);
  await expect(questions.getByRole("link", { name: "Фрагмент 1" })).toHaveAttribute("href", anchor);
  await meeting.getByRole("button", { name: "Обновить встречу" }).click();
  await expect(questions).toContainText("Какая версия сметы актуальна?");
  const minutes = await request.get(`/api/v1/meetings/${meetingId}/minutes`);
  expect(await minutes.json()).toMatchObject({
    questions: [{ kind: "question", text: "Какая версия сметы актуальна?" }]
  });
  expect(savedQuestions).toBe(1);
  await meeting.getByLabel("Фрагмент для итога").selectOption("0");
  await meeting.getByLabel("Текст итога").fill("Запросить новую смету");
  await meeting.getByRole("button", { name: "Сохранить задачу встречи" }).click();
  await expect(meeting.getByRole("list", { name: "Задачи из встречи" })).toContainText(
    "Запросить новую смету"
  );
  await meeting.getByRole("button", { name: "Завершить и сформировать итог" }).click();
  await expect(meeting).toContainText("статус ended");
  let missions = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/v1/stars/missions")
      missions++;
  });
  await meeting.getByRole("button", { name: "Подготовить поручение Stars" }).click();
  await expect(page).toHaveURL(/\/stars/);
  await expect(page.getByLabel("Проект команды")).toHaveValue(project.id);
  await expect(page.getByLabel("Поручение", { exact: true })).toHaveValue("Запросить новую смету");
  expect(missions).toBe(0);
  const mission = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/v1/stars/missions" &&
      response.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Начать миссию" }).click();
  const response = await mission;
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({
    goal: "Запросить новую смету",
    team_scope: project.id
  });
  expect(missions).toBe(1);
});

test("recovers a voice Work response after disconnect and downloads the exact saved result", async ({
  page,
  request
}) => {
  const created = await request.post("/api/v1/projects/empty", {
    data: { title: "Результат голосового Work", client_project_id: crypto.randomUUID() }
  });
  expect(created.status()).toBe(201);
  const { project } = (await created.json()) as { project: { id: string } };
  const path = "/api/v1/projects/" + project.id + "/work";
  expect(
    (
      await request.put("/api/v1/projects/" + project.id + "/autonomy-profile", {
        data: { base_level: "A2", overrides: [], expected_version: 1 }
      })
    ).status()
  ).toBe(200);
  await speechFixture(page, 25, ["поставь задачу подготовить тестовый отчёт"], false, true);
  const open = async () => {
    await expect(page.getByRole("heading", { name: "Результат голосового Work" })).toBeVisible();
    await page.getByLabel("Настройки чата", { exact: true }).click();
    await page.getByRole("button", { name: "Голосовой помощник", exact: true }).click();
  };
  let writes = 0;
  let committed: { id: string; request: { goal: string } } | undefined;
  const destination = "**" + path;
  await page.route(destination, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    writes++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    committed = (await response.json()) as typeof committed;
    await route.abort("connectionreset");
  });
  await page.goto("/?project=" + project.id);
  await open();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  const task = page.getByRole("region", { name: "Подтверждение голосовой задачи" });
  const corrected = "Создай полный документ с уточнённым планом сверки";
  await task.getByLabel("Поручение Koswork").fill(corrected);
  await task.getByRole("button", { name: "Поставить задачу" }).click();
  await expect.poll(() => committed?.request.goal).toBe(corrected);
  const id = committed!.id;
  await page.reload();
  await open();
  const result = page.getByRole("region", { name: "Результат голосового поручения" });
  await expect(result.getByRole("link", { name: "Открыть задачу Koswork" })).toHaveAttribute(
    "href",
    new RegExp(id)
  );
  const file = result.getByRole("link", { name: "result.md", exact: true });
  await expect(file).toBeVisible();
  const url = await file.getAttribute("href");
  expect(url).toBe(path + "/" + id + "/files/result.md");
  const download = await request.get(url!);
  expect(download.status()).toBe(200);
  expect(await download.text()).toContain("Живая модель не вызывалась");
  const playback = result.getByRole("button", { name: "Озвучить результат Koswork" });
  await playback.click();
  await expect
    .poll(() => page.evaluate(() => (Reflect.get(window, "voiceSpoken") as string[]).join(" ")))
    .toContain("result.md");
  expect(await page.evaluate(() => Reflect.get(window, "voicePlaybackChoice") as string)).toBe(
    "fixture-local-ru"
  );
  await expect
    .poll(() => page.evaluate(() => (Reflect.get(window, "voiceSpoken") as string[]).join(" ")))
    .toContain("Живая модель не вызывалась");
  const saved = await request.get(path + "/" + id);
  expect(await saved.json()).toMatchObject({ status: "completed", request: { goal: corrected } });
  expect(writes).toBe(1);
});

test("stops a disconnected audio session and resumes using the selected language and voice", async ({
  page
}) => {
  await speechFixture(page, 600, ["Это прерванная запись", "Summarize a project plan"]);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: new EventTarget()
    });
  });
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/api\/v1\/chats/.test(request.url())) posts++;
  });
  await page.goto("/");
  await page.evaluate(() => {
    Object.defineProperty(window.speechSynthesis, "getVoices", {
      value: () => [{ voiceURI: "local-en", name: "Fixture English", lang: "en-US" }]
    });
  });
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Голосовой помощник" });
  await dialog.getByText("Язык и голос", { exact: true }).click();
  await dialog.getByLabel("Язык распознавания").selectOption("en-US");
  await dialog.getByLabel("Голос браузера").selectOption("local-en");
  await dialog.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "voiceStarted") as number))
    .toBe(1);
  await page.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event("devicechange")));
  await expect(dialog.getByText(/Аудиоустройства изменились/)).toBeVisible();
  expect(posts).toBe(0);
  await dialog.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "voicePlaybackChoice") as string))
    .toBe("local-en");
  expect(await page.evaluate(() => Reflect.get(window, "voiceRecognitionLanguage") as string)).toBe(
    "en-US"
  );
  expect(posts).toBe(1);
});

test("imports an owner recording into a meeting once and hides import after revoke", async ({
  page
}) => {
  await page.setExtraHTTPHeaders({ "x-kosmora-e2e-chat-owner": "b" });
  await page.goto("/");
  const open = async () => {
    await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
    return page.getByRole("region", { name: "Тестовый созвон с агентом" });
  };
  let meeting = await open();
  await meeting.getByLabel("Назначение агента").selectOption("minutes");
  await expect(meeting.getByLabel("Делать заметки")).toBeChecked();
  await expect(meeting.getByLabel("Участвовать голосом")).not.toBeChecked();
  await meeting.getByRole("button", { name: "Начать тестовую встречу" }).click();
  const importRecording = async () => {
    const select = meeting.getByLabel("Запись из Studio");
    const option = select.getByRole("option", { name: /Фикстура записи/ });
    await expect(option).toHaveCount(1);
    await select.selectOption((await option.getAttribute("value")) ?? "");
    await meeting.getByLabel("Добавление этой записи согласовано").check();
    await meeting.getByRole("button", { name: "Добавить к встрече" }).click();
    await expect(meeting.getByText("Расшифровка добавлена.")).toBeVisible();
  };
  await meeting.getByText("Добавить готовую расшифровку", { exact: true }).click();
  await importRecording();
  const transcript = meeting.getByRole("list", { name: "Транскрипт встречи" });
  await expect(transcript.getByText(/говорящий не установлен/)).toHaveCount(1);
  await expect(transcript).toContainText("Фикстура записи: согласовано сверить смету.");
  await expect(transcript).toContainText(/SHA-256 [a-f0-9]{64}/);
  await importRecording();
  await expect(transcript.getByText(/говорящий не установлен/)).toHaveCount(1);
  await page.reload();
  meeting = await open();
  await expect(meeting).toContainText("Назначение агента · Протокол встречи");
  await expect(meeting.getByRole("list", { name: "Транскрипт встречи" })).toContainText(
    "Фикстура записи"
  );
  await meeting.getByLabel("Расшифровывать", { exact: true }).click();
  await expect(meeting.getByLabel("Расшифровывать", { exact: true })).not.toBeChecked();
  await expect(meeting.getByText("Добавить готовую расшифровку", { exact: true })).toHaveCount(0);
});

test("dictates a Stars goal and launches one mission after explicit confirmation", async ({
  page,
  request
}) => {
  const response = await request.post("/api/v1/projects/empty", {
    data: { title: "Тест голосового поручения Stars", client_project_id: crypto.randomUUID() }
  });
  expect(response.status()).toBe(201);
  const { project } = (await response.json()) as { project: { id: string } };
  const draft = "Сверить список условий и сохранить вывод.";
  await speechFixture(page, 25, [draft]);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => Promise.resolve(new MediaStream()) }
    });
  });
  let creates = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/v1/stars/missions")
      creates++;
  });
  await page.goto("/stars");
  await page.getByLabel("Проект команды").selectOption(project.id);
  const editor = page.getByLabel("Поручение", { exact: true });
  await editor.fill("");
  await page.getByLabel("Голосовой ввод", { exact: true }).click();
  await page.getByRole("button", { name: "Диктовать в браузере" }).click();
  await expect(editor).toHaveValue(draft);
  expect(creates).toBe(0);
  const accepted = page.waitForResponse(
    (res) =>
      new URL(res.url()).pathname === "/api/v1/stars/missions" && res.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Начать миссию" }).click();
  const created = await accepted;
  expect(created.ok()).toBe(true);
  expect(await created.json()).toMatchObject({ goal: draft, team_scope: project.id });
  expect(creates).toBe(1);
});

test("keeps an unsupported navigation command local", async ({ page }) => {
  await speechFixture(page, 25, ["открой неизвестный раздел"]);
  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
  await page.getByRole("button", { name: "Говорить", exact: true }).click();
  await expect(
    page.getByText("Эта команда навигации недоступна голосом.", { exact: false })
  ).toBeVisible();
  expect(posts.filter((url) => /\/api\/v1\/(chats|projects)/.test(url))).toEqual([]);
});

test("reuses the confirmed voice request after reload when the first POST never reached Work", async ({
  page,
  request
}) => {
  const response = await request.post("/api/v1/projects/empty", {
    data: { title: "Повтор голосового Work", client_project_id: crypto.randomUUID() }
  });
  expect(response.status()).toBe(201);
  const { project } = (await response.json()) as { project: { id: string } };
  const path = "/api/v1/projects/" + project.id + "/work";
  const inputs: string[] = [];
  await page.route("**" + path, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const body = route.request().postDataJSON() as { client_request_id: string };
    inputs.push(body.client_request_id);
    if (inputs.length === 1) return route.abort("connectionreset");
    await route.continue();
  });
  await speechFixture(page, 25, ["поставь задачу подготовить отчёт о проверке"]);
  const confirm = async () => {
    await expect(page.getByRole("heading", { name: "Повтор голосового Work" })).toBeVisible();
    await page.getByLabel("Настройки чата", { exact: true }).click();
    await page.getByRole("button", { name: "Голосовой помощник", exact: true }).click();
    await page.getByRole("button", { name: "Говорить", exact: true }).click();
    await page.getByRole("button", { name: "Поставить задачу", exact: true }).click();
  };
  await page.goto("/?project=" + project.id);
  await confirm();
  await expect.poll(() => inputs.length).toBe(1);
  expect(await (await request.get(path)).json()).toEqual({ items: [] });
  await page.reload();
  await confirm();
  await expect(page.getByRole("link", { name: "Открыть задачу Koswork" })).toBeVisible();
  expect(inputs).toEqual([inputs[0], inputs[0]]);
  expect(((await (await request.get(path)).json()) as { items: unknown[] }).items).toHaveLength(1);
});

for (const width of [1440, 390])
  test("local voice volume and sleep stop the microphone at " + width, async ({ page }, info) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width, height: 844 });
    await speechFixture(page, 50, ["Громкость голоса тридцать процентов", "Усни", "Который час"]);
    const chatWrites: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && /\/api\/v1\/(chats|projects)/.test(r.url()))
        chatWrites.push(r.url());
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Открыть голосового помощника", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Голосовой помощник" });
    await dialog.getByRole("button", { name: "Позвонить помощнику" }).click();
    await expect(dialog.getByText(/Микрофон выключен. Для продолжения/)).toBeVisible();
    await dialog.getByText("Язык и голос", { exact: true }).click();
    const volume = dialog.getByRole("slider", { name: "Громкость ответов" });
    await expect(volume).toHaveValue("30");
    await volume.scrollIntoViewIfNeeded();
    await dialog
      .locator("details")
      .filter({ has: page.getByRole("slider", { name: "Громкость ответов" }) })
      .screenshot({ path: info.outputPath("voice.png"), animations: "disabled" });
    await volume.press("ArrowRight");
    await expect(volume).toHaveValue("31");
    expect(await page.evaluate(() => Reflect.get(window, "voiceStarted") as number)).toBe(2);
    expect(await page.evaluate(() => Reflect.get(window, "voiceSpoken") as string[])).toEqual([
      "Громкость ответов — 30 %."
    ]);
    await dialog.getByRole("button", { name: "Говорить", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => Reflect.get(window, "voiceStarted") as number))
      .toBe(3);
    await expect
      .poll(() => page.evaluate(() => (Reflect.get(window, "voiceSpoken") as string[]).length))
      .toBe(2);
    expect(chatWrites).toEqual([]);
  });
