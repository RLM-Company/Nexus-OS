# 02_OPENCODE — интеграция (общие файлы)

## Изменённые общие файлы

- `apps/api/src/server.ts` (отдельный integration-коммит `3daabd49`):
  - импорт `AutomationScheduler` / `AutomationRunner`;
  - `let automationScheduler: AutomationScheduler | undefined;`;
  - `const starsMissionStore = new StarsMissionStore(database.sqlite);` поднят до
    `buildApp` (раньше создавался инлайново в dependencies — теперь одна инстанция
    переиспользуется scheduler'ом; поведение то же);
  - после `app.listen(...)`: конструкция scheduler'а из существующих store'ов и
    `automationScheduler.start()` рядом с другими фоновыми координаторами;
  - в обоих путях остановки (shutdown по SIGINT/SIGTERM и catch при старте):
    `automationScheduler?.stop()` добавлен в `Promise.all`.
- Конфликтных изменений нет: остальные общие файлы (app.ts, contracts, exports,
  lockfile) не тронуты. Миграций не требуется — используются таблицы 0082/0083.

## Конфликтующие файлы (для интегратора)

- `apps/api/src/server.ts` — правки вокруг импортов (`ProjectAutomationStore`),
  объявления переменных, блока shutdown и блока старта после listen.
  Вероятность конфликта: низкая; правки компактны и локальны.
- `packages/db/src/automation-store.ts` — только добавление трёх методов после
  `listRuns`, без изменения существующих.

## Как отключить/настроить

- `KOSMORA_AUTOMATION_TICK_MS` — период такта (по умолчанию 15000; 0 — только
  ручной tick, старое поведение сохранено через endpoint).
