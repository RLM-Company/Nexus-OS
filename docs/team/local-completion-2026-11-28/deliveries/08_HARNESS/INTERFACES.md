# Интерфейсы 08_HARNESS (срез 1 — арбитраж и перенос задач)

База: main `132e609d7c6c47b13097437e3b56fe2bb5187ed7`.
Ветка: `completion/stars-20261128`, изолированный worktree `stars-completion`.

## Новые контракты

### 1. Арбитраж конфликтов указаний (`packages/core/src/stars-mission.ts`)

- Новый event `resolve` для `applyStarsMissionEvent`:
  `{ type: "resolve", actor, decision, chosen_from, expected_version? }`.
- Условия: миссия в `paused` с `stop_reason === "CONFLICTING_INSTRUCTIONS"`;
  `decision` не пуст; если указан `chosen_from`, он должен совпадать с
  источником записанного конфликта.
- Эффект: `stage: "working"`, `stop_reason: null`, `question: null`;
  новое поле `StarsMission.resolution` хранит решение дословно
  (`actor`, `decision`, `chosen_from`, `at`); проигравшая инструкция остаётся
  в `conflicts` — история не переписывается.
- Технический PASS результата (event `verify`) и принятие человеком (event
  `accept`, `accepted_by_human`) остаются раздельными.

### 2. Перенос задачи между исполнителями (`packages/core/src/stars-runner-boundary.ts`)

- `transferRunnerLease({ source, target, active, checkpoint })`:
  source обязателен `active`, target — `requested` на тот же `task_id`;
  после переноса ровно один активный lease на задачу, source → `cancelled`,
  target → `active`.
- Checkpoint копируется дословно, но локально привязанные поля
  (`device_handle`, `credentials`, `secrets`, `environment_payload`,
  `access_token`) вырезаются — устройства и секреты не переезжают на другой
  runner вместе с checkpoint'ом.
- `stars-runner-adapter` остаётся изолированным тестовым исполнителем; remote
  production runner подключается на той же lease-границе.

## Проверено

- `packages/core` 523 passed (62 файла), включая 5 новых тестов:
  арбитраж (запись решения, отказ без источника), перенос (strip секретов,
  запрет дублей, запрет неактивного source), иерархия two-project команды.
- `packages/db test/stars-org-upgrade.test.ts` — passed.
- `scripts/stars-acceptance.mjs` — STARS ACCEPTANCE PASSED.
- core typecheck — 0.

## Границы

Общие контракты не менялись; миграций нет; никакого второго scheduler/store.
