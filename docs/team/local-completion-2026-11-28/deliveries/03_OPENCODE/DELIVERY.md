# DELIVERY — 03_OPENCODE (реальные интеграции)

**База:** `132e609d7c6c47b13097437e3b56fe2bb5187ed7`.
**Ветка:** `completion/integrations-20261128`.
**Head:** см. `git rev-parse HEAD` ветки; PR сдаётся отдельно.

## Точный список действительно работающего

| Сервис                          | Статус                                                                                                                                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Mail (Gmail API v1)      | Реальный транспорт и полный lifecycle; подтверждено автотестами и воспроизводимым сценарием над скриптованным Google-эндпоинтом. Живой OAuth требует кредов владельца (env), не подменён фикстурой.            |
| Google Calendar (API v3)        | Реальный транспорт и полный lifecycle (create → readback → verified correction); та же оговорка про живой OAuth.                                                                                               |
| Google Drive                    | Реальный транспорт (был); добавлен provider-side token revoke при disconnect с честным `remote_revoked`.                                                                                                       |
| Пользовательский HTTP-коннектор | Hardened transport: redirect-refusal, bounded timeout, transport-held credentials, discovery, revoke; fetchImpl остаётся инъекцией vetted-кода (production не ходит в сеть без решения владельца).             |
| MCP                             | Существующий env-configured HTTP-pilot не менялся; дублирующий event store не создавался.                                                                                                                      |
| Calendar/Mail fixtures          | Остались тест-контуром (`FIXTURE_SERVICE_CONNECTORS`), из production-каталога исключены; реальные сервисы — отдельные дескрипторы `REAL_SERVICE_CONNECTORS`, в каталог попадают только при включённом runtime. |

## Проверки

```
node scripts/run-services-scenario.mjs        # 8/8, exit 0
pnpm --filter @cosmora/tool-runtime exec vitest run        # 101 pass / 5 skip
pnpm --filter @cosmora/contracts exec vitest run           # 304
pnpm --filter @cosmora/api exec vitest run test/google-services.test.ts test/google-service-routes.test.ts   # 14
pnpm --filter @cosmora/web exec vitest run src/app/personal-settings/google-services-flow.test.ts            # 4
# typecheck + lint: api / tool-runtime / web — все зелёные
```

## Коммиты

- `a4bee874` — реальные Gmail/Calendar: auth, cipher, store, transports,
  service facade, routes, registry binding, дескрипторы (10 тестов).
- `5dce1d6a` — integration: AppDependencies, server assembly, миграция 0084.
- `ed6bc4e5` — HTTP lifecycle-тесты через buildApp (4 теста).
- `968493ad` — панель personal-settings + flow-хелпер (4 теста).
- `665ea449` — Drive provider-side revoke.
- `7376b25f` — hardened HTTP-коннектор (redirect/timeout/credentials/discovery/revoke).
- `18f8050a` — воспроизводимый сценарий приёмки (8/8) + артефакты.

## Открытые ограничения

1. Живая OAuth-приёмка не выполнена — нужен Google OAuth-клиент (scopes
   gmail.compose, gmail.readonly, calendar.events), назначенный тестовый
   адресат и https-origin; всё уже поддержано env-конфигурацией.
2. Пользовательский HTTP-коннектор в production не подключён к серверу —
   точка инъекции `AppDependencies.httpConnectorTransport` сохранена; выбор
   конкретного сервиса — решение владельца (панель-конфигуратор — следующий срез).
3. События в automation inbox маршрутизируются только при привязанном
   workflow (`workflow_id` + `definition_version`); иначе честный
   `delivered: false, reason: WORKFLOW_NOT_BOUND` — не подделываем completed.
4. Per-user MCP-реестр и stdio-транспорт остаются вне этого среза.
