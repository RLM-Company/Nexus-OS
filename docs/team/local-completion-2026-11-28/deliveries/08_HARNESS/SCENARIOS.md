# Сценарии 08_HARNESS Stars (фактические прогоны)

База: main `132e609d`. Ветка `completion/stars-20261128`. Изолированный worktree
`stars-completion`. Все проверки — на синтетических данных, без живых
провайдеров, VPS и платных вызовов.

## Сценарий 1 — работающая команда (сквозной, через WorkDAG)

`apps/api/test/stars-real-team.test.ts`:

1. Постоянная org через `POST /api/v1/stars/org/stars-wave`: owner → chief →
   submanager (проект А, зоны research/delivery) → два исполнителя + senior.
2. Миссия: brief (критерии + правила приёмки) → plan (1 manager + 2 исполнителя,
   зависимость ex-b→ex-a).
3. Делегирование: `POST /missions/:id/delegation` по зонам — DAG создан на
   реальном проекте (fix PROJECT_NOT_FOUND).
4. Исполнение: `run_plan` + волны `advance()`/`execute()` через настоящий
   `ManagerWorkCoordinator` с локальной mock-моделью — оба узла `completed`.
5. Зависимость: второй исполнитель получил артефакт первого через
   `source_artifact_ids`.
6. Отчёты: исполнители публикуют `result` с artifact_ref; senior `verify`;
   `combine` → completed; `accept` → `accepted_by_human` (человек ≠ PASS).
   Технический PASS модели и принятие человеком раздельны.

## Сценарий 2 — арбитраж несовместимых указаний

`packages/core/test/stars-arbitration-transfer.test.ts`: конфликт ставит миссию
на паузу с `CONFLICTING_INSTRUCTIONS`; `resolve` требует записанного источника
и сохраняет решение дословно в `StarsMission.resolution`; проигравшая
инструкция остаётся в `conflicts`.

## Сценарий 3 — перенос между двумя изолированными исполнителями

`apps/api/test/stars-runner-handoff.test.ts`: worker A (local) берёт lease,
выполняет первый шаг и падает; checkpoint несёт точный список выполненных
шагов; `transferRunnerLease` гасит lease A, активирует lease B (новый holder)
и вырезает `device_handle`/`credentials` из checkpoint; worker B (remote,
свой каталог) возобновляет задачу и завершает остаток ровно один раз.
Двойной lease при активном A, повторный lease завершённой задачи и
повторный dispatch завершённого задания — отклоняются.

## Сценарий 4 — отказ и замена

`packages/core/test/stars-lifecycle-core.test.ts` + `stars-full-scenario.test.ts`:
fail → replace с handoff незавершённой части; restart через JSON round-trip
восстанавливает состояние без ручного completed; поздний результат не
оживляет отменённую миссию; prepare/verify/report шаги сохраняются.

## Среды исполнения

- `apps/api` тесты: in-memory SQLite, локальный mock-провайдер (`mock` adapter),
  реальный `ManagerWorkCoordinator` + `WorkDagCoordinator`.
- Изолированные runner'ы: два отдельных каталога `mkdtempSync` в S3-подобной
  тестовой папке (не облако), lease-граница через core.
- `stars-runner-adapter` — изолированный тестовый исполнитель; облачный сценарий
  не заявлен.

## Команды

```bash
pnpm --filter @cosmora/core exec vitest run --pool=threads --maxWorkers=1 --testTimeout=30000 test/stars-arbitration-transfer.test.ts
pnpm --filter @cosmora/api exec vitest run --pool=threads --maxWorkers=1 --testTimeout=120000 test/stars-real-team.test.ts test/stars-runner-handoff.test.ts test/stars-delegation-api.test.ts test/stars-mission.test.ts test/stars-org-api.test.ts
pnpm --filter @cosmora/core exec vitest run --pool=threads --maxWorkers=1 --testTimeout=60000 test/stars-lifecycle-core.test.ts test/stars-full-scenario.test.ts test/stars-hierarchy.test.ts
node scripts/stars-acceptance.mjs
node scripts/check-secrets.mjs
```
