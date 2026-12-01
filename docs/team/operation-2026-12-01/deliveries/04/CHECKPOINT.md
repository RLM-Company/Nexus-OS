# №4 · Koscode

База `c4b835f5964d19b3b2281923ed7aa2c9e45f76c6` из [#723](https://github.com/RLM-Company/Nexus-OS/pull/723). Ветка `closure/04-koscode-20261201`. HEAD соответствует вершине Draft PR этой ветки.

## Первый срез

Вход `/code-agent`, выбор проекта и сохранённой задачи. На базовом SHA браузер воспроизвёл перенос текста задания и списка путей из первого проекта во второй после подтверждённого перехода. Отказ от перехода сохранял правку и поля. Исправление очищает состояние новой задачи при смене проекта и создании другого проекта. Использован текущий диалог отказа от несохранённых правок.

Прогон Playwright с `--grep 'dirty project changes|unavailable project from a link|history selection survives'` дал 3/3 после исправления. Временный локальный конфиг использовал `next dev --webpack` и Chromium 158. Исходный запуск dev-конфига остановился до тестов из-за настройки Turbopack.

Из [#713](https://github.com/RLM-Company/Nexus-OS/pull/713) сверены локальная Git-фикстура, продолжение прерванной задачи и отдельный сценарий публикации. База уже содержит эти пути. Базовые API-проверки Code Agent дали 124 passed и один skip.

Первый срез опубликован в [#733](https://github.com/RLM-Company/Nexus-OS/pull/733) на `ee0ca341`. Ниже зафиксирован последующий прогон рабочей петли.

## Срез редактора и Git-петли

В `apps/web/src/app/code-agent` устаревший ответ предпросмотра больше не меняет локальный diff после конфликта предложения. Перед переносом сравниваются активная задача, предложение, базовый SHA и digest снимка. Регрессия сначала показала замену текста на `stale preview text` после получения нового предложения. После исправления несохранённый diff остаётся до явного восстановления. Перед очисткой неподанного черновика задания при смене проекта показывается отдельное подтверждение, если редактор ещё чист. Отказ сохраняет поля, согласие возвращает ветку к умолчанию.

В `apps/api/test/code-agent-workbench.acceptance.test.ts` стандартный маршрут создания задачи получил синтетический issue и два явно выбранных файла. Git‑фикстура создаёт настоящий базовый commit и blob IDs. Синтетическая модель через текущий Model Gateway вернула diff для этой базы. Через действующие HTTP клиент и sidecar исполнителя прошли два запуска Node.js на точных файловых снимках. Первый упал на проверке сложения `6 !== 5` с exit 1. После правки проверка и ограничение доступа за пределами workspace прошли с exit 0. Отдельная задача с отключённым production executor сохранила `unavailable` без токена публикации.

Транспорт GitHub работает на фикстуре. Production адаптер записал настоящий Git commit и локальный ref, затем транспорт зарегистрировал синтетический Draft PR и оборвал ответ. После перезапуска API повторное подтверждение нашло один PR по сохранённому SHA и ветке и вернуло тот же URL. Diff Git совпал с проверенной версией. Чужой владелец получил 404. При публикации второй задачи со сдвинувшимся base SHA адаптер вернул 409 до записи. Исходная задача сохранила свою квитанцию. [Квитанция фикстуры, diff и stdout/stderr](FIXTURE_RECEIPT.json)

Отмена, timeout, восстановление, отложенные ответы, явная загрузка новой версии, недоступная прямая ссылка и чужая задача покрыты целевыми API, runtime и браузерными проверками. Локальный исполнитель для этого прогона использовал тестовый Node.js с файловыми разрешениями. Production OCI проверяется в существующем GitHub job «Code sandbox isolation». В локальном окружении Docker/Podman и закреплённый образ отсутствуют, поэтому OCI‑сценарии были пропущены.

### Воспроизведение

```sh
KOSCODE_FIXTURE_REPORT="$(pwd)/docs/team/operation-2026-12-01/deliveries/04/FIXTURE_RECEIPT.json" pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts test/code-agent.test.ts test/code-agent-github-tree.test.ts test/code-agent-view.test.ts
pnpm --filter @cosmora/tool-runtime exec vitest run test/code-agent-workspace.test.ts test/code-agent-workspace.oci.test.ts test/code-agent-git.oci.test.ts test/code-agent-sidecar.test.ts test/code-agent-diff.test.ts test/code-agent-result.test.ts
pnpm --filter @cosmora/web exec vitest run src/app/code-agent
pnpm test:coscode-acceptance-guards
KOSMORA_E2E_PRODUCTION=1 pnpm --filter @cosmora/web exec playwright test -c playwright.code-agent.config.ts
```

API — 125 passed, 1 OCI skip. Runtime — 77 passed, 5 OCI skip. Web unit — 16 passed. Защита операторского live‑скрипта — 8 passed. На production‑сборке браузера прошли 49 сценариев. На итоговом коде повторно прошли пять целевых браузерных сценариев, включая новый переход с неподанным черновиком. Типизация API и web, сборка API и web, линтер изменённых исходников, Prettier, secret scan и diff check прошли.

### Живой сценарий

Владелец назначает отдельные URL стенда, репозиторий, ветку, базовый SHA и модель и отдельно разрешает один Draft PR. Стенд обслуживает назначенный репозиторий и использует минимально ограниченный токен. Для живой модельной проверки вход `/code-agent?project=<id>`. Пройти задачу на двух файлах, проверить предложенный diff, получить подтверждённую OCI квитанцию и создать один Draft PR после подтверждения. Сохранить SHA, снимок, команду, stdout/stderr, exit status и URL. При потерянном ответе вернуться к той же задаче и выполнить сверку.

Существующий операторский сценарий из #713 отдельно повторяет живую публикацию адаптером на назначенной трёхфайловой ветке. Он требует заранее заданных `GH_TOKEN`, `CODE_AGENT_TEST_IMAGE` и явного назначения, а предложение здесь синтетическое.

```sh
COSCODE_LIVE_GITHUB_APPROVE="$ASSIGNED_REPO:$ASSIGNED_BRANCH" \
COSCODE_LIVE_GITHUB_BASE_SHA="$ASSIGNED_BASE_SHA" \
pnpm --filter @cosmora/api exec node --import tsx --conditions=development test/code-agent-live-github.acceptance.ts
```

Живой продуктовый Draft PR ожидает владельческого назначения. Draft PR поставки находится на Nexus-OS.
