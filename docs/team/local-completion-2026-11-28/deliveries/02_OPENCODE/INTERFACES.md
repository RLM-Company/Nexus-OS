# 02_OPENCODE — самостоятельная автоматизация: интерфейсы

База: `132e609d7c6c47b13097437e3b56fe2bb5187ed7` (main). Ветка: `completion/automation-20261128`.

## Новое публичное поведение (без новых маршрутов)

- Сервер сам, без ручного `POST /api/v1/automation/tick`, выполняет цикл:
  due-расписание → сохранённый запуск → WorkDAG → проверенный результат.
  Такт: `setInterval`, по умолчанию 15 c, `KOSMORA_AUTOMATION_TICK_MS` переопределяет
  (0 запрещает таймер). Таймер `unref`-нут, не держит процесс.
- Существующие маршруты не менялись (контракты совместимы):
  - `POST /api/v1/automation/triggers` — создание процедуры (schedule/event/manual);
  - `GET /api/v1/automation/triggers` — триггеры + `next_runs` (ближайшие запуски);
  - `POST /api/v1/automation/runs/:id/control` — confirm/cancel/pause/resume/run;
  - `GET /api/v1/automation/runs` / `runs/:id` — история, журнал и причина остановки;
  - `GET /api/v1/projects/:id/work-dags/:dagId/results.zip` — скачиваемый результат.

## Новые внутренние интерфейсы

- `apps/api/src/automation-scheduler.ts` — `AutomationScheduler`:
  - `start()` / `stop()` / `tick()` / `tickSafely()`;
  - summary тика: `{ collected, started, resumed, recovered, errors }` — пишется в лог.
- `AutomationStore` (packages/db) — три read-only кросс-владельческих скана:
  - `listDueScheduleTriggers(limit)` — включённые schedule-триггеры с истёкшим due_at;
  - `listRunsWithExpiredLeases(limit)` — queued + claimed/running с истёкшим lease;
  - `listActiveRuns(limit)` — queued/claimed/running.
    Owner-fence остаётся в per-owner collect/claim методах.
- `AutomationRunner`:
  - `launch()` армирует план каноническим paid-гейтом `run_plan`
    (`acknowledge_cost: true`, `max_model_requests = min(96, max(3, nodes*3))`) —
    как `auto_start` в workflow-routes; координаторский таймер 200 мс исполняет узлы;
  - `start()` при наличии `dag_id` продолжит существующий план (`resume`), а не создаёт
    новый DAG: running/waiting → вернуть run в running; `paused/RESTART_REQUIRES_RESUME`
    → явный `run_plan` (завершённые шаги не повторяются); owner/emergency-пауза →
    снять claim и ждать; `stopped` → failed `WORK_PLAN_STOPPED` с причиной;
  - confirmation-гейт не срабатывает повторно после подтверждения
    (`external_action_id` уже на run) — устранён ping-pong awaiting↔queued;
  - `reconcile()` маппит `execution.status === "stopped"` в failed с причиной.

## Инварианты отсутствия дублей

- Запуск по расписанию: `UNIQUE(owner_id, occurrence_key)` (`schedule:trigger:due_at`)
  — повторный тик/второй worker не создаёт второй run.
- События: дедупликация по `(source, event_id)` в inbox — повтор возвращает
  `dedupe: true` и тот же run.
- Исполнение: CAS-claim (`status='queued'` + version) и lease 60 c; два экземпляра
  сервера безопасны; истёкший lease возвращается в очередь и продолжается.
- План: `run_plan` повторно — `AUTO_PLAN_ACTIVE`/`PLAN_COMPLETED` защищают от
  повторного армирования; завершённые узлы сохраняют свои `work_id`.
