# INTEGRATION — 03_OPENCODE

## Общие поверхности (минимально, отдельные коммиты)

- `packages/db/migrations/0084_google_service_connections.sql` — новая
  нумерация после опубликованной 0083, без перенумерования. Таблицы
  создаются с IF NOT EXISTS; повторная накатка безопасна; атомарность —
  построчно через statement-breakpoint.
- `apps/api/src/app.ts` — одно поле `AppDependencies.googleServices` и два
  аргумента в `registerConnectorRoutes(..., googleServices, automation)`.
- `apps/api/src/server.ts` — сборка `configuredGoogleServices` рядом с Drive;
  без env-включения возвращает null и не добавляет поведение.
- `packages/tool-runtime/src/connector-catalog.ts` — аддитивный экспорт
  `REAL_SERVICE_CONNECTORS`; `FIRST_SLICE_CONNECTORS` не менялся (существующие
  тесты каталога проходят без правок).
- `package.json` — ничего: сценарий запускается `node scripts/...` напрямую.

## Регистрация

- Дескрипторы `google-gmail` / `google-calendar` регистрируются в
  ConnectorRegistry только когда runtime собран; transports биндятся в том же
  месте, Confirmations/step-up наследуются от GuardedToolRuntime.
- Статус-эндпоинт показывает новые коннекторы только при включённом runtime;
  `transport_wired` остаётся честным.

## Совместимость

- Fixtures (`mail-fixture`, `calendar-fixture`) не пересекаются с новыми id;
  их production-исключение сохранено (test `fixture-service-adapters.test.ts`
  и `connector-status.test.ts` проходят без изменений).
- Drive: подпись `GoogleDriveConnection.disconnect` расширена возвращаемым
  значением; внутренний store-метод `readGrantForDisconnect` новый, старый
  `readGrant(context)` не менялся.
- HTTP-коннектор: `HttpFetch` получил опциональный `signal` в init —
  обратная совместимость с существующими fixtures сохранена.
- Membership/Stars/память/execution API Codex не затронуты.
- Sidebar/чат/logo/UI-правила соблюдены: панель добавлена в существующую
  страницу personal-settings.

## Известные конфликтные файлы для интегратора

- `apps/api/src/app.ts`, `apps/api/src/server.ts`, `apps/api/src/connector-routes.ts` —
  точки injection; при параллельных волнах ждать мелких конфликтов.
- `packages/db/migrations/` — проверять, что 0084 остаётся следующей после
  последней опубликованной.
