# 02_OPENCODE — контрольная точка

## Факты

- База: `132e609d7c6c47b13097437e3b56fe2bb5187ed7` (main на 2026-11-28, refs обновлены).
- Ветка: `completion/automation-20261128`, изолированный worktree `Nexus-OS-automation`.
- Коммиты:
  - `7cf60d57` — функция: scheduler, runner (resume/run_plan/reconcile), store-сканы,
    тесты, UI-ссылка на результат;
  - `3daabd49` — integration: server.ts lifecycle (отдельный коммит по правилам волны).

## Найденный разрыв (глубже, чем «нет таймера»)

1. Единственный такт был ручным и per-owner (`POST /api/v1/automation/tick`).
2. `AutomationRunner.launch()` создавал DAG, но не ставил `execution` — таймер
   координатора (`dag.advance`) пропускал такие планы: автоматический запуск
   фактически не исполнялся никогда (manual-тест компенсировал это вручную).
3. После рестарта DAG становился `paused/RESTART_REQUIRES_RESUME`, но continuation
   для автоматических run'ов не существовало; повторный `start()` создавал бы
   второй DAG (дубль работы).

## Что сделано

- `AutomationScheduler` — единый серверный такт: recover → collect → start → reconcile.
- Планы армируются каноническим `run_plan` (paid-gate, бюджет `nodes*3`, кламп 3..96).
- Рестарт: тот же DAG, явный automated `run_plan` как continuation, завершённые шаги
  не повторяются (проверено по `work_id` и по вызовам модели).
- Confirmation-гейт: не автоподтверждается, устранён ping-pong после confirm.
- Отзыв доступа (owner-fence): тик не собирает и не claim-ит, ошибка записывается.
- UI: ссылка «Скачать результат» (results.zip) для успешных запусков — только в
  настройках автоматизации, без изменений sidebar/chat/logo.

## Проверки

- `apps/api`: tsc 0, eslint 0, vitest 100/100 (5 файлов зоны, включая 7 новых).
- `packages/db`: tsc 0, eslint 0, vitest зелёный.
- prettier: все затронутые файлы clean.
- CI: см. DELIVERY.md (проверка по PR).

## Ограничения

- Живой provider/модель недоступны в среде (нет ключей) — всё fixture на реальном
  SQLite/DAG/координаторе, но без настоящей модели.
- Внешние транспорты коннекторов и OAuth — OC2; публичные API очереди/webhooks — Codex.
- `status.json` и чужие отчёты не менялись.
