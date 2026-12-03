# Состояние Drive в каталоге интеграций

Ветка `closure/integration-catalog-status`, BASE_SHA `f336edd77399734f5a85834005645722fe012582`. HEAD_SHA и итоговый merge фиксирует PR.

Карточка Drive принимает состояние владельца из существующего `GET /api/v1/storage/drive`. До исправления после успешного подключения карточка продолжала показывать ожидание. Проверка Chromium сначала воспроизвела отсутствие статуса «Подключён». Карточка теперь показывает подключение, подготовку папки, отсутствие подключения или недоступность настройки. При ошибке запроса состояние остаётся неизвестным. Проверка использует текущую сессию владельца и возвращаемый публичный вид без токенов.

- `KOSMORA_E2E_CHROMIUM_EXECUTABLE=/tmp/chromium pnpm --filter @cosmora/web exec playwright test -c playwright.acceptance.config.ts integrations-catalog.spec.ts google-drive-settings.spec.ts`. OAuth-ответы в этом прогоне синтетические.
- `pnpm --filter @cosmora/api exec vitest run --maxWorkers=2 test/connector-status.test.ts test/google-drive-connection.test.ts test/google-drive-authorization.test.ts test/google-drive-snapshots.test.ts test/github-integration.test.ts` — 96 проверок. Используются существующие API, хранилище и тестовые транспорты провайдеров.

Живая проверка ждёт назначенный аккаунт Drive и разрешённые папку, файл и проект восстановления.
