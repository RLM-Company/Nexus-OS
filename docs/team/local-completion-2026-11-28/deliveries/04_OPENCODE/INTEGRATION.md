# OC4 Desktop — INTEGRATION

## Общие файлы (минимальные integration-изменения)

Ни одного. Все изменения в зоне владения:
`desktop/windows/{executor-bridge.cjs, computer-session.cjs,
computer-recovery-events.cjs, browser/native-acceptance.cjs, package.json,
test/*}` и delivery-документы. `packages/contracts`, `app.ts`, `server.ts`,
exports, lockfile, миграции — не затронуты.

## Точки подключения (production-путь)

1. `computer-session.cjs`: `state.bridge = createExecutorBridge({...})`
   после верификации context/workspace; `state.bridge.authorize(action)`
   перед journal `dispatching`. Активно для всех трёх executionMode.
2. `browser/native-acceptance.cjs`: стадии `office-cycle` и
   `lease-handover` выполняются существующим packaged GUI acceptance
   workflow (job "Windows desktop") — без нового CI.
3. `package.json` (desktop/windows): `executor-bridge.cjs` в `build.files`
   и `node --check` — упакованный runtime требует модуль (package-graph
   тест проверяет граф).

## Возможные конфликты

- `computer-recovery-events.cjs` EVENTS — если соседние чаты добавляют
  kinds, слияние тривиально (объект-словарь).
- Иной агент параллельно менял native-acceptance в прошлой волне — в этой
  волне файл был без локальных правок до моих вставок.

## Совместимость

- Fix `5311ec02` (lease release при stale queued observation) сохранён;
  его тест проходит в полном прогоне.
- COMPUTER_INPUT_REJECTED намеренно не классифицирован — контракт
  зафиксирован тестом ("focus and pointer refusals ..." → последний assert).
