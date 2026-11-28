# DELIVERY — 05_OPENCODE Koscode completion

## Точные SHA

- base: `132e609d7c6c47b13097437e3b56fe2bb5187ed7`
- head: `146eb98cc7a4de29aa56962273cd96ac7852f7f0`
- branch: `completion/koscode-20261128`
- PR: https://github.com/RLM-Company/Nexus-OS/pull/713
- worktree: `C:\Users\Александр\Documents\Codex\2026-11-28\kosmora-oc5-koscode-completion`

## Коммиты

1. `74f89f66` feat(koscode): reopen cancelled and interrupted tasks without forking publication
2. `b8f789e3` feat(koscode): parameterize live Draft PR acceptance for owner-assigned test repository
3. `e3cb6a1f` test(koscode): prove damaged multi-file patch applies atomically or not at all

## Финальная приёмка — что выполнено и чем подтверждено

Модельный сценарий «получает маленький дефект → сам меняет код → проверка →
исправление → diff → один Draft PR после подтверждения; повтор не создаёт
второй» пройден вертикалью `code-agent.test.ts` (реальный ModelGateway +
ManagerService + policy + durable store, детерминированный модель-адаптер) и
`code-agent-workbench.acceptance.test.ts` (реальный `node --test` в
fixture-исполнителе на локальном git-репозитории, fixture GitHub-транспорт,
ровно один branch+PR). Внешний живой Draft PR — не выполнен, blockers ниже.

## Результаты прогонов этой волны (фактические)

- apps/api: 167 passed / 1 skipped (6 файлов).
- packages/tool-runtime: 77 passed (4 файла).
- apps/web: 16 passed (5 файлов).
- typecheck api/web/tool-runtime: чисто. eslint изменённых файлов: чисто.

## Вход/выход SHA тестового контура

- Fixture-репозиторий: создаётся `createTestRepository` локально; входной
  commit SHA фиксируется в `run.base_sha`, выходной — `pr.head.sha` в
  acceptance-тестах (значения детерминированы фикстурой).
- Live-скрипт пишет receipt.json с `base_sha`, `output_sha`, `main_before`,
  `main_after`, `pr`, счётчиком POST-запросов GitHub. В этой среде не
  выполнялся: блокеры ниже.

## Живые блокеры (честно, не обходились)

1. Выделенный тестовый репозиторий/ветка от владельца — не назначены
   (старая `ops/coscode-live-base-2026-11-12` → 404). Публикация в рабочий
   репозиторий RLM-Company/Nexus-OS запрещена инструкцией.
2. `GH_TOKEN`, `CODE_AGENT_TEST_IMAGE` (pinned OCI-образ) и docker —
   недоступны в среде.
3. `.env` с учётными данными провайдера в worktree отсутствует — живой
   модельный прогон (qwen3.8-flash) не запускался; модельная часть принята
   детерминированной вертикалью реального gateway.

## Ограничения и следующий шаг

- Reopen не открывает задачи с созданным draft (путь repair/reconcile) —
  сознательное ограничение против второго PR.
- Лимит перезапусков подготовки: 3; редактирование сохранённого результата
  не ограничено (бесплатное, без модели).
- Live-скрипт готов к прогону сразу после назначения репозитория/ветки,
  токена и pinned image; публикация только туда.
