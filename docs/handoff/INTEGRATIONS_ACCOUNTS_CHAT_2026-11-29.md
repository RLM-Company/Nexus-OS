# Подключение аккаунтов и использование источников в чате

Продолжение PR #718. Работа только в репозитории; регистрации приложений,
входа в реальные аккаунты, платных запросов и выкладки на VPS в этой поставке нет.

## Реализованный путь

1. В «Интеграциях» владелец выбирает проект и подключает Gmail, Google Calendar,
   Outlook Mail, Outlook Calendar, Slack или Notion через сайт сервиса.
2. Состояние входа связано с владельцем, его сессией, проектом, сервисом и
   секретом исходной вкладки. Callback сам не обменивает код. Исходная вкладка
   удаляет код из адреса и один раз завершает обмен. Повторная отправка кода
   не производится после неоднозначного сетевого результата.
3. Access/refresh tokens сохраняются в SQLite только как AES-256-GCM ciphertext,
   связанный с владельцем/проектом/сервисом. Пароли сервисов в Kosmora не вводятся.
4. Отдельный выключенный по умолчанию переключатель разрешает источник для чатов
   проекта. Это не отменяет разрешения проекта и подтверждения операций.
5. Чат может искать/читать разрешённые источники через структурированные tool calls.
   Этот путь подключён к проектному SSE, обычным проектным чатам и Work-чатам,
   в том числе к серверному фоновому исполнителю. Чат вне проекта и конфиденциальный
   чат не получают проектные инструменты. Личные подключения владельца не передаются
   другому участнику проекта автоматически.
6. Вызовы используют существующий ConnectorRegistry/GuardedToolRuntime, журнал,
   хеш аргументов, идемпотентность и аварийный стоп. Модель не управляет URL,
   HTTP-методом или токеном. WAITING_CONFIRMATION не считается результатом чтения.
7. Каждая итерация модели имеет отдельный request/idempotency key и последовательный
   номер попытки. Промежуточные итерации оплачиваются/учитываются отдельно, общий
   расход запуска суммируется по committed-записям; неизвестный расход остаётся null.
   Gmail MIME/base64 декодируется перед передачей модели с учётом charset, HTML
   передаётся только как помеченный текст источника. Имена вложений видны, содержимое
   не скачивается; недоступный/неподдерживаемый/слишком большой текст явно отмечается.
   Полный исходный ответ сервиса сохраняется в receipt без изменения.
8. Отключение сразу очищает локальный grant, сбрасывает разрешение чата и блокирует
   поздний callback/результат старого подключения. Это **локальное отключение**:
   разрешение приложения у Google/Microsoft/Slack/Notion отзывается отдельно на их сайте.

## Настройка оператором

Миграция: `0084_service_accounts.sql`, без DDL при старте приложения.

- `WEB_ORIGIN`: публичный HTTPS-домен без порта, пути, query или hash. Настройка
  OAuth отключена для HTTP/localhost/IP; loopback-фикстуры не доказывают production OAuth.
- `KOSMORA_INTEGRATION_ENCRYPTION_KEY`: канонический base64 от 32 случайных байт.
  Хранить и резервировать отдельно от БД; потеря/неверная смена ключа потребует
  повторного подключения аккаунтов. Не помещать ключ в git или браузер.
- `KOSMORA_INTEGRATION_GOOGLE_CLIENT_ID` / `..._CLIENT_SECRET`.
- `KOSMORA_INTEGRATION_MICROSOFT_CLIENT_ID` / `..._CLIENT_SECRET`.
- `KOSMORA_INTEGRATION_SLACK_CLIENT_ID` / `..._CLIENT_SECRET` и
  `KOSMORA_INTEGRATION_SLACK_PKCE=1`. В Slack-приложении действительно включить PKCE;
  при PKCE-обмене кода client secret не отправляется, при HTTPS web-refresh отправляется.
  Поиск использует user scope `search:read`.
- `KOSMORA_INTEGRATION_NOTION_CLIENT_ID` / `..._CLIENT_SECRET`. Настроить read-only
  capabilities и выбранные страницы в Notion: его доступ не выражается OAuth scopes.

Зарегистрировать **точные** redirect URI:

```text
https://<домен>/api/v1/integrations/oauth/google/callback
https://<домен>/api/v1/integrations/oauth/microsoft/callback
https://<домен>/api/v1/integrations/oauth/slack/callback
https://<домен>/api/v1/integrations/oauth/notion/callback
```

Google scopes: `gmail.readonly` либо `calendar.readonly` (полные URI в коде).
Microsoft: `Mail.Read` либо `Calendars.Read`, плюс `offline_access`.
PKCE S256: Google, Microsoft, Slack; Notion использует confidential-client Basic auth.
Возвращённые scopes проверяются, более широкий grant отклоняется.
Потребуются настройки consent/publishing/verification конкретного провайдера.

Обновление expiring-токена выполняется один раз для одновременных чтений. При
ошибке rotating refresh нет слепого повтора: grant очищается, нужен повторный вход.
Потерянный при перезапуске ответ refresh также требует переподключения. HTTP 401
и известные revoked/expired ошибки Slack очищают локальный grant. Ответы операций
и privacy export не содержат сохранённых OAuth tokens; privacy deletion удаляет их.

Состояние незавершённого OAuth хранится в памяти процесса (10 минут). При рестарте
вход начинают заново; для нескольких API-реплик нужна общая pending-state БД либо
sticky routing. Refresh CAS защищает сохранённый grant, но это не полноценная
многорепличная OAuth-оркестрация.

## Границы

- Один аккаунт на пару проект/сервис. Несколько аккаунтов и несколько MCP-серверов
  требуют отдельного расширения модели подключения.
- Восемь native read-операций из PR #718; новых write-permissions нет.
- Общий MCP tools/call и operator allowlist из #718 сохранены. Универсального
  OAuth для любого стороннего MCP-сервера пока нет.
- Модель должна иметь проверенный `tool_calling` в registry и поддерживающий
  протокол адаптер. При отсутствии такого маршрута запуск с источниками отклоняется
  до запроса; код не объявляет слабую/непроверенную модель поддерживающей инструменты.
- Результаты сервисов — недоверенные данные. Передаются только успешные receipts;
  слишком большой результат явно обозначен RESULT_TOO_LARGE, без скрытого обрезания.
  Один ответ ограничен восемью итерациями/16 calls для остановки циклов, это не новый
  тарифный лимит. Письма/события читаются страницами, не весь аккаунт одним запросом.
- Work-чат с источниками — не весь DAG-исполнитель Koswork. Инструменты для его
  специализированных задач, автоматическое продолжение после подтверждения,
  универсальный MCP OAuth и остальные сервисы каталога остаются отдельными задачами.
- Каталог ChatGPT меняется и зависит от региона/тарифа. «Все интеграции ChatGPT»
  не объявляются реализованными по наличию карточек в каталоге Kosmora.

## Проверки

Локальные и CI-результаты фиксируются в описании PR по точному SHA. Тесты проверяют
контракты четырёх OAuth-провайдеров, refresh, owner/project/session/tab fences,
гонки отключения, запреты policy, чтение через модель, полный учёт итераций,
изоляцию конфиденциальных чатов и foreground/background исполнение.

Browser-сценарии используют synthetic consent и подменённые HTTP-ответы, не реальные
аккаунты. Они проверяют одноразовый callback, отсутствие proof, явный opt-in,
отключение, отсутствие overflow при 390px. Для живой готовности отдельно нужны
реальные регистрации/входы четырёх провайдеров и модель с подтверждёнными tools.

## Первичные источники

- [Google OAuth web server](https://developers.google.com/identity/protocols/oauth2/web-server)
- [Microsoft authorization code + PKCE](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
- [Slack OAuth](https://docs.slack.dev/authentication/installing-with-oauth/)
- [Slack PKCE](https://docs.slack.dev/authentication/using-pkce/)
- [Slack rotation](https://docs.slack.dev/authentication/using-token-rotation/)
- [Notion authorization](https://developers.notion.com/guides/authorization/overview)

Собственный код с переиспользованием существующих Drive encryption/privacy-patterns
и ModelGateway tool transcript. Новых production-зависимостей нет.
