# DS3 — внешние подключения и developer API (декабрь 2026)

## Цель и границы

Ветка `team/ds3-integrations-api-20261206`, база main `90adb284a11a3930f2e5b9e7cef58971d04a36ba`.
Изолированный worktree `ds3-integrations`. Область — внешние подключения Kosmora
и технически пригодный API для сторонних приложений. Не добавлялись биллинг,
цены, квоты, оплата, условия сервисов за владельца; production во время паузы
не менялся. Секреты и токены в поставку не включены.

## Законченные срезы

### 1. Восстановление прерванной внешней записи (`8253db17`)

`apps/api/test/fixtures/service-write-interrupted.ts` открывал SQLite-журнал
в отдельном fork-процессе без bootstrap API, поэтому таблица
`kosmora_service_write_operations` отсутствовала и reconcile падал с
`SQLITE_ERROR`. Исправление: фикстура гарантирует наличие таблицы из
канонической миграции `0088_service_write_operations.sql` без импорта тяжёлого
migration runner в cold tsx startup. Тест получил Windows-реалистичный таймаут
(45 s вместо 10 s) — уже существующий сигнальный таймаут IPC составлял 30 s и
был жёстко ограничен 10 s.

Проверка: `service-write` 23/23. Ключевые сценарии — потеря ответа провайдера,
неопределённый эффект без повторной мутации, readback, отзыв доступа,
истёкший токен, ограничение частоты, отмена, идемпотентность по `operation_id`.

### 2. Четыре состояния каталога интеграций (`29b4c2ee`)

Карточка каталога больше не означает работающий сервис. Вместо «API чтения»
для всех реализованных адаптеров и «Запланировано» для остальных каталог
показывает четыре состояния, вычисляемые из живого статуса Drive, проекта и
коннекторов: `Подключённое`, `Доступно к настройке`, `Ограниченное`,
`Неподдерживаемое`. Обновлены e2e-ожидания `integrations-catalog.spec.ts` и
`navigation-integration.spec.ts`. Дизайн, иконки и токены не менялись.

## Карта проверенных областей (фактические прогоны)

| Область                                                               | Тесты                                                                  | Результат  |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------- |
| Developer API (ключи, области, streaming, async, отмена, idempotency) | `developer-api`, `developer-task-runtime`, `developer-speed-benchmark` | 22 passed  |
| OAuth lifecycle, service integrations, request key                    | `service-oauth`, `service-integrations`, `integration-request-key`     | 38 passed  |
| MCP discovery/tool call/transport                                     | `mcp-discovery`, `mcp-tool-call`, `mcp-transport`                      | 30 passed  |
| Google Drive grant/read/save/replay/revoke                            | 6 drive-espec                                                          | 111 passed |
| Service write (потеря ответа/дубликаты/отмена/отзыв)                  | `service-write`                                                        | 23 passed  |

Локальные проверки: API typecheck 0, API lint 0, web typecheck 0, web lint 0,
prettier green.

## Команды

```bash
pnpm --filter @cosmora/api exec vitest run --pool=threads --maxWorkers=1 --testTimeout=60000 test/service-write.test.ts
pnpm --filter @cosmora/api exec vitest run --pool=threads --maxWorkers=1 --testTimeout=60000 test/developer-api.test.ts test/developer-task-runtime.test.ts test/developer-speed-benchmark.test.ts
pnpm --filter @cosmora/api exec vitest run --pool=threads --maxWorkers=1 --testTimeout=60000 test/service-oauth.test.ts test/service-integrations.test.ts test/integration-request-key.test.ts
pnpm --filter @cosmora/api exec vitest run --pool=threads --maxWorkers=1 --testTimeout=60000 test/mcp-discovery.test.ts test/mcp-tool-call.test.ts test/mcp-transport.test.ts
pnpm --filter @cosmora/api exec vitest run --pool=threads --maxWorkers=1 --testTimeout=60000 test/google-drive-authorization.test.ts test/google-drive-connection.test.ts test/google-drive-storage.test.ts test/google-drive-backups.test.ts test/google-drive-snapshots.test.ts test/drive-connector-lifecycle.test.ts
pnpm --filter @cosmora/web run typecheck
```

## Миграции и совместимость

Новых миграций БД нет. Исправление использует уже существующую миграцию
`0088_service_write_operations.sql` в тестовом fork-процессе. Старые подключения
и данные не изменяются; откат — откат двух коммитов.

## Реальные незакрытые пункты и внешние блокеры

1. **Живая приёмка Google/MCP** — нет реального аккаунта, grant и токенов.
   Точное действие: выдать тестовый Google Workspace аккаунт с явно выбранными
   Drive-материалами и OAuth-клиент, затем прогнать grant → чтение → сохранение
   → повтор → отзыв → отказ на реальном провайдере. Пока все эффекты —
   синтетические фикстуры, живая приёмка **не выполнена**.
2. **Живой MCP/HTTP сервис** — нет доступного third-party сервиса с реальными
   capabilities. Точное действие: указать HTTPS-адрес и credentials тестового
   сервиса, поддерживающего существующий протокол, затем проверить handshake,
   capabilities, таймауты и отказ. Универсальное подключение «любого сервиса»
   не обещается.
3. **Developer API живой клиент** — нет внешнего потребителя. Точное действие:
   выдать два изолированных ключа с разными scope и прогнать streaming,
   асинхронный результат, отмену и отозванный ключ на реальном HTTP-стенде.
4. **CI точного head** — проверяется в PR #808; ссылка и SHA фиксируются в
   `DS3.json` после завершения.

Ответственные за внешние пункты — владелец интеграционных аккаунтов и
интегратор (для OC2 GitHub-подключения). Свою часть — корректное подключение
GitHub для OC2 — адаптер обеспечивает контрактно; реальный токен CLI
интегратора в продукт не скопирован.
