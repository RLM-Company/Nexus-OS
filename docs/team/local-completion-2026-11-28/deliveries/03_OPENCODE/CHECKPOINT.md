# CHECKPOINT — 03_OPENCODE

**Обновлено:** 29 ноября 2026. **База:** `132e609d`.
**Ветка:** `completion/integrations-20261128`.

## Выполнено

- Реальные Gmail/Calendar коннекторы: полный lifecycle (connect → минимальный
  доступ → чтение → подготовка → подтверждение → операция → журнал → отзыв),
  PKCE per-service, AES-GCM гранты, идемпотентный журнал операций,
  rfc822msgid-восстановление потерянной отправки, readback-корректировка
  календаря, провайдерский revoke.
- Registry: `REAL_SERVICE_CONNECTORS` + transports, bound только при
  включённом runtime; production-каталог без env не изменился.
- Automation inbox OC1: события доставляются через существующий
  `AutomationStore.recordEventReceipt` с dedupe; второй store не создавался.
- Drive: provider-side token revocation при disconnect.
- HTTP-коннектор: hardened (redirect/timeout/credentials/discovery/revoke).
- UI: панель «Google Mail и Calendar» в personal-settings.
- Миграция 0084; fixture Mail/Calendar остались вне production-каталога.

## Проверки (последний прогон)

- Сценарий приёмки: 8/8, exit 0 (`scripts/run-services-scenario.mjs`).
- api: google-services 10 + routes 4 + полный регресс смежных сюит.
- tool-runtime: 101 pass/5 skip (в т.ч. 8 hardened HTTP-тестов).
- contracts: 304; web: flow 4.
- typecheck/lint: api, tool-runtime, web — зелёные.

## Точка продолжения

1. Живая OAuth-приёмка после выдачи кредов владельцем (env уже поддержан).
2. Панель-конфигуратор пользовательского HTTP-коннектора + server injection
   для выбранного владельцем сервиса.
3. Per-user MCP-реестр (сейчас pilot env-configured).
4. Сдача PR и сверка CI.
