# Сценарии и приёмка 03_OPENCODE

## Воспроизводимый прогон (реальные модули, скриптованный Google-эндпоинт)

```
node scripts/run-services-scenario.mjs --out=<dedicated dir>
# или: pnpm test:services-scenario
```

Фактический прогон 29 ноября 2026: **passed: true**, **8/8**, exit 0.
Артефакты: [ACCEPTANCE/result.json](ACCEPTANCE/result.json),
[ACCEPTANCE/actions.jsonl](ACCEPTANCE/actions.jsonl).

| #   | Сценарий                                                                                  | Результат |
| --- | ----------------------------------------------------------------------------------------- | --------- |
| 01  | Два аккаунта подключаются независимо, минимальный доступ проверен до записи гранта        | pass      |
| 02  | Чужому владельцу отказано: чужие операции и журнал невидимы                               | pass      |
| 03  | Письмо: черновик → подтверждённая отправка ТОЛЬКО назначенному адресату; повтор без дубля | pass      |
| 04  | Календарь: тестовое событие → readback → корректировка → повторная проверка               | pass      |
| 05  | Истёкший доступ: прозрачный refresh на token-эндпоинте                                    | pass      |
| 06  | Отзыв во время операции: провайдерский revoke + tombstone, отправка невозможна            | pass      |
| 07  | Секреты: только шифрованный столбец; view/журнал без токенов                              | pass      |
| 08  | События идут в существующий OC1-контракт `automation_event_inbox`                         | pass      |

## Автотесты

- `apps/api/test/google-services.test.ts` — 10/10: lifecycle, два аккаунта,
  foreign owner, designated recipient, uncertain-потеря и reconciliation через
  rfc822msgid, refresh, календарь с корректировкой, revoke, privacy-fence,
  миграция/дедупликация.
- `apps/api/test/google-service-routes.test.ts` — 4/4: полный HTTP-цикл через
  `buildApp` (status каталог честный, cross-origin 403, foreign owner 409,
  mail-loop с журналом и revoke, calendar-loop с корректировкой).
- `packages/tool-runtime/test/http-connector.test.ts` — 8/8: старые проверки
  плюс redirect-refusal, transport-held credentials + revoke, bounded discovery,
  различимые сетевая ошибка и таймаут.
- `apps/web/src/app/personal-settings/google-services-flow.test.ts` — 4/4:
  валидация OAuth-старта, per-tab binding, парсинг callback, отказ tamper.
- `apps/api/test/google-drive-connection.test.ts` — 15/15 (в т.ч. provider
  revoke при disconnect).
- Регресс: tool-runtime 101 pass/5 skip, contracts 304, api — все смежные
  сюиты (connector-status 2, automation, drive 50, github, mcp 20).

## Приёмка из задания — статус

- ✅ Два аккаунта, отказ чужому владельцу, истёкший доступ, отзыв во время
  операции — покрыты unit-тестами и сценарием (скриптованный Google).
- ✅ Письмо: черновик (реальный в Gmail) и подтверждённая отправка только
  назначенному адресату — enforced на уровне сервиса.
- ✅ Календарь: тестовое событие с readback и корректировкой.
- ⚠️ **Живая OAuth-приёмка не выполнялась** — нет выданных Google OAuth-кредов
  и тестового ящика. Код и инфраструктура готовы: включается env-переменными
  (см. INTERFACES.md), фикстурой live не подменялась. Требуется от владельца:
  OAuth-клиент с закреплёнными scope, назначенный тестовый адресат, https-origin.
- ✅ Drive reconnect/revoke — provider-side revocation реализована и покрыта.
- ✅ HTTP/MCP-коннектор — hardened (redirect/timeout/credentials/discovery/revoke).

## UI

Панель «Google Mail и Calendar» в personal-settings (`#google-services`):
подключение с per-tab binding, честный статус, чтение, подготовка с явным
подтверждением, журнал операций, отключение с отчётом об отзыве. Общий
sidebar/чат/logo не изменялись (UI_RULES соблюдены).
