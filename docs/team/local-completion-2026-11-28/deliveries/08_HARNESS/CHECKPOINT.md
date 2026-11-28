# CHECKPOINT — 08_HARNESS Stars (2026-11-28)

Ветка `completion/stars-20261128`, база main `132e609d7c6c47b13097437e3b56fe2bb5187ed7`,
изолированный worktree `stars-completion`. PR: создаётся после первого среза.

## Выполнено

1. `05b22644` — арбитраж конфликтов (`resolve` + `StarsMission.resolution`)
   и перенос local↔remote (`transferRunnerLease`) со strip'ом устройств/секретов.
2. Delivery-документы заведены.

## Проверено в последнем запуске

- `packages/core`: 523 passed / 62 файла (включая lifecycle, full-scenario,
  delegation, hierarchy, runner-boundary, новые arbitration/transfer).
- `packages/db test/stars-org-upgrade.test.ts` — passed.
- `scripts/stars-acceptance.mjs` — STARS ACCEPTANCE PASSED (brief → plan → fail →
  replace → message → result ×2 → verify ×2 → combine → JSON round-trip).
- core typecheck — 0.

## Очередь следующих срезов

1. **Реальные модельные агенты через WorkDAG**: прогон delegated nodes через
   `ManagerWorkCoordinator` с mock-провайдером (как в work-dag.test), чтение
   разрешённых результатов зависимым узлом и возврат общего проверенного
   артефакта в миссию — сценарий с двумя проектами и иерархией.
2. Сообщения/уточнения агент↔агент в API-маршрутах (core events уже есть).
3. Очередь B: heartbeat/lease expiry в адаптере и перенос на изолированных
   процессах (dispatchIsolatedRunner + transferRunnerLease + real file transfer).
4. Карта/панели: показ `resolution` и настоящих состояний агентов.

## Блокеры

- Реальный remote runner и облачная приёмка — только при отдельном окружении;
  stars-runner-adapter остаётся тестовым и так и называется.
