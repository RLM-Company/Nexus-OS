# Интерфейсы поставки 03_OPENCODE (реальные интеграции)

**База:** `132e609d7c6c47b13097437e3b56fe2bb5187ed7`.
**Ветка:** `completion/integrations-20261128`.

## Реальные сервисы: Google Mail + Google Calendar

Выбранная поддержанная пара — Gmail API v1 и Calendar API v3, один доверенный
Google OAuth-инфраструктурный паттерн (эталон `GoogleDriveAuthorization`):
PKCE S256, одноразовый короткоживущий pending-state, offline access,
prompt=consent. Зоны закреплены минимальными scope:

- Gmail: `https://www.googleapis.com/auth/gmail.compose` +
  `https://www.googleapis.com/auth/gmail.readonly`;
- Calendar: `https://www.googleapis.com/auth/calendar.events`.

Scope проверяется на каждом token-exchange/refresh (`validGoogleServiceGrant`);
расширение scope по запросу невозможно.

### Файлы

| Модуль                                                             | Роль                                                                       |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `apps/api/src/cloud-storage/google-mail-calendar-contract.ts`      | типы гранта/сервиса, pinned scopes, bounded body read                      |
| `apps/api/src/cloud-storage/google-mail-calendar-authorization.ts` | per-service PKCE consent, exchange, refresh, cancel                        |
| `apps/api/src/cloud-storage/google-service-grant-cipher.ts`        | AES-256-GCM seal/open c AAD `kosmora-service-grant-v1\0<service>\0<owner>` |
| `apps/api/src/cloud-storage/google-service-store.ts`               | SQLite-журнал подключений и операций (миграция 0084)                       |
| `apps/api/src/cloud-storage/gmail-transport.ts`                    | Gmail API v1: profile, list/get messages, drafts, send, rfc822msgid-поиск  |
| `apps/api/src/cloud-storage/calendar-transport.ts`                 | Calendar API v3: calendar, create/get/patch events                         |
| `apps/api/src/cloud-storage/google-mail-calendar-service.ts`       | фасад полного lifecycle                                                    |
| `apps/api/src/cloud-storage/google-services-runtime.ts`            | сборка из env, отключено без `KOSMORA_GOOGLE_SERVICES_ENABLED=1`           |
| `apps/api/src/google-service-routes.ts`                            | HTTP: view/connect/callback/finish/disconnect/mail/calendar/operations     |
| `apps/api/src/google-service-connector-transport.ts`               | binding описаний в ConnectorRegistry                                       |
| `apps/api/src/google-service-catalog` (в `connector-catalog.ts`)   | дескрипторы `google-gmail`, `google-calendar` в `REAL_SERVICE_CONNECTORS`  |

### Lifecycle и гарантии

- **Подключение** → проверка минимального доступа (profile/calendar) ДО записи
  гранта → **чтение** → **подготовка изменения** (реальный черновик Gmail /
  локальная подготовка события) → **подтверждение владельца** → **реальная
  операция** → **журнал** (`kosmora_service_operations`) → **отзыв**
  (provider-side `oauth2.googleapis.com/revoke` + локальный tombstone).
- **Идемпотентность:** `client_request_id` → одна строка операции; повтор
  подтверждения возвращает ту же квитанцию, второго сетевого вызова нет.
- **Потерянный ответ:** сетевой сбой при отправке → операция `uncertain`;
  reconciliation проверяет черновик и ищет отправленное письмо по локально
  сгенерированному `Message-ID` (`<operationId@kosmora.operations>`), дубликат
  не создаётся. Календарь создаёт событие из журнального контекста.
- **Обновление/истечение токена:** авто-refresh за 60 c до истечения и один
  retry после 401; `invalid_grant` → честный `SERVICE_AUTH_REQUIRED`.
- **Отмена/владелец:** foreign owner не видит чужих операций
  (`SERVICE_OPERATION_NOT_FOUND`), privacy-epoch закрывает все операции
  (`OWNER_DATA_FENCED`), другой владелец имеет отдельный connection_id.
- **Секреты:** только в шифрованном столбце `grant_ciphertext`; в descriptor,
  журнале, HTTP-ответах и view токенов нет (проверено тестами и сценарием).
- **Automation inbox OC1:** события `mail.sent` / `calendar.event.created`
  доставляются в существующий `automation_event_inbox` через
  `AutomationStore.recordEventReceipt` (dedupe по owner+source+event_id);
  второй event store не создаётся. Без привязанного workflow доставка
  честно возвращает `delivered: false`.

### Env-параметры для живого включения

```
KOSMORA_GOOGLE_SERVICES_ENABLED=1
KOSMORA_GOOGLE_SERVICES_CLIENT_ID / KOSMORA_GOOGLE_SERVICES_CLIENT_SECRET
  (или общий KOSMORA_GOOGLE_CLIENT_ID / KOSMORA_GOOGLE_CLIENT_SECRET)
KOSMORA_SERVICES_ENCRYPTION_KEY   # 32 байта base64
KOSMORA_SERVICES_TEST_RECIPIENT   # назначенный тестовый адресат
```

Redirect URI: `<origin>/api/v1/integrations/google-services/callback`.

## Drive reconnect/revoke

`GoogleDriveConnection.disconnect` теперь отзывает сохранённый грант на
стороне Google (`oauth2.googleapis.com/revoke`) до локального tombstone и
возвращает честный `remote_revoked` (route `/api/v1/storage/drive/disconnect`
пробрасывает его в ответ). Сбой удалённого отзыва не блокирует отключение.

## Пользовательский HTTP-коннектор

`packages/tool-runtime/src/http-connector.ts` усилен по петле:

- redirect-статусы отклоняются (`CONNECTOR_REDIRECT_NOT_ALLOWED`) — vetted
  fetch создаётся с `redirect: "error"`, тихие переходы к неверифицированным
  целям невозможны;
- каждый вызов ограничен 20 с (`CONNECTOR_TIMEOUT` c сохранённым cause),
  сетевой сбой отдельный (`CONNECTOR_FETCH_FAILED`);
- credential-заголовок резолвится внутри vetted транспорта в момент вызова;
  из входа модели по-прежнему вырезаются `authorization`/`x-api-key`/`cookie`;
  отсутствие креденшелa — типизированный `CONNECTOR_CREDENTIAL_MISSING`;
- capability discovery (`discoverHttpConnectorCapabilities`) идёт по тем же
  allowlist-правилам; unknown-форматы не угадываются;
- `revoke()` делегирует очистку владельцу креденшелa.

Граница честности: «совместимое API» не означает поддержку произвольного
сервиса — вызов разрешён только в пределах origin и allowlist-префиксов.

## Общий поверхность (integration-коммит)

`AppDependencies.googleServices`, сборка в `server.ts` (только при env),
`migration 0084` (таблицы `kosmora_service_connections`,
`kosmora_service_operations`). Каталог без включённого runtime не меняется.
