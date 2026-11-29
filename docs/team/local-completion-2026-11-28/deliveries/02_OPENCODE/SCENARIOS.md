# 02_OPENCODE — проверенные сценарии

Файл: `apps/api/test/automation-scheduler.test.ts` (7 тестов, все fixture, без внешних вызовов).
Реестр + существующие: `automation.test.ts`, `automation-real-path.test.ts`, `work-dag.test.ts` —
итого 100/100 в пяти файлах зоны.

Команды (из `apps/api`, node_modules главной рабочей копии):

```
node ../../Nexus-OS/node_modules/vitest/vitest.mjs run test/automation-scheduler.test.ts --testTimeout=90000   # 7/7
node ../../Nexus-OS/node_modules/vitest/vitest.mjs run test/automation.test.ts test/automation-real-path.test.ts test/work-dag.test.ts test/project-automation.test.ts --testTimeout=90000
node ../../Nexus-OS/node_modules/typescript/bin/tsc -p tsconfig.json --noEmit      # 0 (apps/api и packages/db)
node ../../Nexus-OS/node_modules/eslint/bin/eslint.js src test                     # 0
```

## Сценарии приёмки → тесты

1. **Запуск по времени без ручного tick + скачиваемый файл**
   `runs a due procedure end-to-end without any manual tick...` — создаю once-процедуру
   с due_at в прошлом, включаю `AutomationScheduler.start()` и реальный таймер
   координатора; ничего вручную не дёргаю; run доходит до `succeeded`;
   `GET .../work-dags/:dagId/results.zip` → 200, архив содержит `report.md`.
2. **Повторный тик/повтор события не создают второе действие**
   `never duplicates a run on repeated ticks...` — после успеха два `tick()`:
   число runs, DAG и вызовы модели не меняются; ровно 1 DAG.
3. **Два workers**
   `keeps two schedulers on one queue...` — два `AutomationScheduler` с разными
   `leaseOwner` на одной БД: 1 run, 1 DAG, шаг исполнен один раз (CAS-claim).
4. **Перезапуск процесса на середине**
   `resumes a mid-run process restart...` — двухшаговая процедура; шаг 1 завершён,
   «краш» (lease протух), новый координатор + `recoverAutomation()`, новый scheduler:
   тот же run, тот же DAG, `run_plan` продолжает план; `work_id` шага 1 сохранён,
   цель шага 1 после рестарта ни разу не отправляется в модель (завершённый шаг
   не выполняется заново); run → `succeeded`.
5. **Отзыв разрешения и отмена следующей операции**
   `stops collecting and starting when the owner is fenced...` — пауза триггера до
   тика → collected=0; owner-fence (`fenceOwner`) → тик не собирает и не claim-ит,
   ошибка `OWNER_DATA_FENCED` записана в summary, runs пусто; снятие fence →
   процедура выполняется сама.
6. **Подтверждения**
   `runs a confirmation gate through the scheduler loop...` — процедура с
   confirmation → `awaiting_confirmation`; повторные тики не подтверждают и не
   исполняют (0 вызовов модели); после `confirm` следующий тик продолжает тот же
   run до `succeeded`.
7. **Повтор события коннектора**
   `records a connector event once...` — одно событие → run; повтор того же
   `(source, event_id)` → `dedupe: true`, run по-прежнему один, квитанция одна.

## Причины остановки видны пользователю

- отменённый план / отменённый шаг → run `cancelled` с причиной (журнал run.events);
- остановленный план (`stopped`) → run `failed`, `WORK_PLAN_STOPPED` + причина;
- owner/emergency-пауза → run остаётся в очереди, причина в журнале;
- ошибки тика пишутся в summary и лог сервера, слепого повтора внешних действий нет
  (внешние действия идут через `external_action` / `markExternalUnknown`, как раньше).

## Честная граница

- Все сценарии fixture (mock-адаптер модели, реальный SQLite, реальный DAG/координатор).
- Внешние коннекторные транспорты и OAuth — зона OC2; в этой поставке событие
  проверяется через общий inbox (`/api/v1/automation/events`), без реальных сервисов.
- Живой прогон на настоящей модели не выполнялся (нет ключей в среде) — см. DELIVERY.md.
