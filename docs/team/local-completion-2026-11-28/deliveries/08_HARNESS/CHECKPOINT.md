# CHECKPOINT — 08_HARNESS Stars (2026-11-29)

Ветка `completion/stars-20261128`, база main `132e609d7c6c47b13097437e3b56fe2bb5187ed7`,
изолированный worktree `stars-completion`. PR #716. Точный head: `a87e72056fa4c4f8622be93cad8458aec0346eac`
(CI: Verify monorepo, Browser acceptance, Code sandbox isolation, API identity
boundary — все success на этом head).

## Выполнено

1. `05b22644` — арбитраж конфликтов (`resolve` + `StarsMission.resolution`)
   и перенос local↔remote (`transferRunnerLease`) со strip'ом устройств/секретов.
2. `f5531b7d` — delivery-документы.
3. `3d53e677` — реальные модельные агенты через WorkDAG: фикс PROJECT_NOT_FOUND
   (DAG создавался с owner вместо project id) + сквозной сценарий
   org → mission → plan → delegation → run_plan → 2 узла completed (mock-модель)
   → source_artifact_ids у зависимого узла → result×2 → verify×2 → combine → accept.
4. `3cd59ea2` — перенос задачи между двумя изолированными runner'ами: worker A
   падает на шаге 2, lease hand-off через `transferRunnerLease` (секреты
   stripped), worker B завершает остаток ровно один раз; двойной lease,
   повторный lease завершённой задачи и повторный dispatch — отклоняются.
5. `a87e7205` — acceptance-артефакт обновлён с полем resolution и отформатирован.

## Проверено

- `packages/core`: 523 passed (вкл. 5 arbitration/transfer тестов).
- `apps/api`: stars-real-team (сквозной), stars-runner-handoff (перенос между
  изолированными runner'ами), stars-delegation-api, stars-mission,
  stars-org-api — все passed. API typecheck 0, contracts typecheck 0,
  API lint 0.
- `scripts/stars-acceptance.mjs` — PASSED. check-secrets green.
- CI head `a87e7205`: все четыре проверки success.

## Очередь следующих срезов

1. Замена/удаление исполнителя на живой миссии (execution/replace) с переносом
   незавершённого; restart через reopen без ручного completed.
2. Поздний результат не оживляет отменённое (покрыто в core; проверить на API).
3. Сообщения агент↔агент через API на живой миссии.
4. Очередь B: dispatchIsolatedRunner + transferRunnerLease на двух изолированных
   workers (local↔local), затем подготовка remote-развёртывания.

## Блокеры

- Реальный remote runner — только при выделенном окружении; adapter остаётся
  тестовым и так называется.
