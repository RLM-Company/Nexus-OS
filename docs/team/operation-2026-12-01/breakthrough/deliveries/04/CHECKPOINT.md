# №4 · Koscode

Ветка `breakthrough/04-koscode-20261201`. Исходный SHA `e721dde7be1dac0fef6c26cad38694a81725538d` из [#723](https://github.com/RLM-Company/Nexus-OS/pull/723). [#733](https://github.com/RLM-Company/Nexus-OS/pull/733) входит в базу. Вход пользователя — `/code-agent`.

## Реальный Git и восстановление OCI

В `packages/tool-runtime/test/code-agent-git.oci.test.ts` проверяются провал и успешный прогон точного двухфайлового патча, конфликт изменённого входного снимка, timeout, отмена и повторная проверка исправленного снимка тем же исполнителем после каждого прерывания. Квитанция сохраняет digest, журнал, exit status, stdout, stderr и подтверждение очистки. Временный Git-репозиторий не имеет remote.

Действующий GitHub job «Code sandbox isolation» уже вызывает этот тест с закреплённым образом и сохраняет OCI-квитанцию. Локальный OCI требует Docker или Podman и разрешённый образ. Квитанция адаптера формируется отдельно через production API и аутентифицированный HTTP executor с локальным Node-исполнителем для фикстуры.

Локально прошли 2 проверки рабочей петли с Git-фикстурой и 77 проверок runtime. OCI-тест локально пропущен, Docker/Podman и закреплённый образ отсутствуют.

```bash
KOSCODE_FIXTURE_REPORT="$PWD/fixture-receipt.json" pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts
CODE_AGENT_TEST_IMAGE="$APPROVED_LOCAL_IMAGE_ID" CODE_AGENT_TEST_RUNTIME=docker CODE_AGENT_GIT_REPORT_DIR="$PWD/oci-evidence" pnpm --filter @cosmora/tool-runtime exec vitest run test/code-agent-git.oci.test.ts
```

Для продуктового Draft PR требуются назначенный отдельный репозиторий, ветка, исходный SHA, разрешённая модель, проверенный executor и отдельное согласие на одну запись.

## Команда проверки и восстановление публикации

Первый срез `12e3d9f946123dfe6e0adffec9848af8c36e75f0` открыт в [Draft PR #740](https://github.com/RLM-Company/Nexus-OS/pull/740). [Code sandbox isolation](https://github.com/RLM-Company/Nexus-OS/actions/runs/46742274620/job/142982347031) прошёл на настоящем OCI. Подтверждены exit 1 и 0, timeout и отмена с проверенной очисткой, оба контрольных повтора завершились с exit 0 и совпадающим digest исправленного снимка. [Квитанции, stdout/stderr и diff](https://github.com/RLM-Company/Nexus-OS/actions/runs/46742274620/artifacts/15537532720).

В `apps/api/src/code-agent/service.ts` устранены два воспроизведённых сбоя. Раньше сохранившаяся отметка об успехе без команды разрешала запись, а автоматическая проверка другой команды переносилась в просмотр. Теперь для публикации требуется одна из действующих команд, прежний результат без команды доступен как история и требует новой явной проверки, перенос автоматического результата требует совпадения команды, предложения и digest. Реестр типов, GitHub-адаптер, авторизация и права OCI остались прежними.

Локальная рабочая петля через production API отклоняет `.env` до чтения GitHub и вызова модели, использует только два выбранных blob, проверяет 404 по прямой ссылке чужого владельца, создаёт локальный Git commit и один синтетический Draft PR. Потеря ответа после создания и рестарт сервиса возвращают тот же URL одним GET. Смена исходной ветки даёт 409 до записей. Расширенный тест действующего job повторяет потерю ответа сразу после реально проверенного в OCI исправления и сверяет записи адаптера. Запрос к внешней модели и продуктовая GitHub-запись в этих тестах отсутствуют.

```bash
pnpm --filter @cosmora/api exec vitest run --maxWorkers=2 --testTimeout=25000 test/code-agent-workbench.acceptance.test.ts test/code-agent.test.ts test/code-agent-github-tree.test.ts test/code-agent-view.test.ts
pnpm --filter @cosmora/api typecheck
pnpm --filter @cosmora/web typecheck
pnpm --filter @cosmora/tool-runtime typecheck
KOSMORA_E2E_PRODUCTION=1 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH="$CHROMIUM" pnpm --filter @cosmora/web exec playwright test -c playwright.code-agent.config.ts
pnpm check:secrets
git diff --check
```

Локальный прогон API — 127 passed и один skip настоящего OCI. Обе новые регрессии воспроизводились до исправления. Scope включает API и существующие проверки UI, runtime и адаптера.

## Назначенный живой запуск

Владелец задаёт `ASSIGNED_REPO`, `ASSIGNED_BRANCH`, `ASSIGNED_BASE_SHA`, модель и разрешение на один Draft PR. Используйте изолированную тестовую базу, закрытую настройку модели и токены, ограниченные назначенным репозиторием. Настроенный production executor использует `CODE_AGENT_EXECUTOR_URL` и `CODE_AGENT_EXECUTOR_TOKEN_FILE`.

Для продуктового пути через UI запустите API и web в двух терминалах с приватной конфигурацией стенда.

```bash
: "${ASSIGNED_REPO:?Нужен назначенный тестовый репозиторий}"
: "${ASSIGNED_BRANCH:?Нужна назначенная ветка}"
: "${ASSIGNED_BASE_SHA:?Нужен назначенный исходный SHA}"
test "${ASSIGNED_REPO,,}" != rlm-company/nexus-os &&
test "$ASSIGNED_REPO" = "${GITHUB_REPOSITORY:?Подключите назначенный репозиторий}" &&
test "${MODEL_PROVIDER:?Настройте разрешённую модель}" != mock &&
test -r "${CODE_AGENT_EXECUTOR_TOKEN_FILE:?Нужен закрытый файл токена executor}" &&
API_HOST=127.0.0.1 API_PORT=3100 MODEL_FALLBACK_TO_MOCK=false MODEL_MAX_ATTEMPTS_PER_ROUTE=1 \
  pnpm --filter @cosmora/api run dev
```

```bash
COSMORA_API_ORIGIN=http://127.0.0.1:3100 pnpm --filter @cosmora/web run dev --port 3000
```

Откройте `http://127.0.0.1:3000/code-agent` в авторизованной тестовой сессии. Выберите назначенную ветку и issue, подтвердите исходный SHA и ровно выбранные файлы. Сверьте предложенный diff, выполните `node-test`, сохраните отчёт и явно подтвердите публикацию один раз. После потери ответа откройте ту же задачу для сверки. Проверьте в GitHub статус Draft, base/head и diff. Сохраните ссылку и квитанцию результатов. Штатный стенд и назначение ещё не предоставлены.

Отдельный живой тест GitHub-адаптера на синтетической трёхфайловой ветке можно воспроизвести существующим операторским сценарием из #713. Он использует разрешённый локальный образ и отдельный токен GitHub. Для нового запуска укажите новый абсолютный каталог квитанций.

```bash
COSCODE_LIVE_GITHUB_APPROVE="$ASSIGNED_REPO:$ASSIGNED_BRANCH" \
COSCODE_LIVE_GITHUB_BASE_SHA="$ASSIGNED_BASE_SHA" \
COSCODE_LIVE_REPORT_DIR="$PWD/live-adapter-evidence" \
CODE_AGENT_TEST_IMAGE="$APPROVED_LOCAL_IMAGE_ID" \
CODE_AGENT_TEST_EXECUTABLE="$(command -v docker)" \
  pnpm --filter @cosmora/api exec node --import tsx --conditions=development test/code-agent-live-github.acceptance.ts
```
