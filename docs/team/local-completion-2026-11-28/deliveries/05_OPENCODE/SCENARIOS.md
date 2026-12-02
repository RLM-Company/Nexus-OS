# SCENARIOS — Koscode completion (05_OPENCODE)

Все сценарии прогнаны в этой ветке; разделение real/mock указано явно.

## A. Полная петля до одного Draft PR (fixture-транспорт, fixture-модель)

`apps/api/test/code-agent-workbench.acceptance.test.ts` — локальный git-фикстурный
репозиторий, реальный `node --test` в fixture-исполнителе, fixture GitHub:
задача → diff → проваленная проверка → возврат ошибки модели → исправление →
повторная проверка → подтверждение → ровно один Draft PR.

## B. Повторное открытие и повторное редактирование (новое)

`apps/api/test/code-agent.test.ts`, describe `reopen of cancelled and
interrupted tasks`:

1. Отмена с сохранённым proposal → reopen → `proposed`, proposal_hash/diff
   не изменились, повтор reopen идемпотентен, review проходит без новых
   GitHub-запросов (история в том же run).
2. Отмена во время model-вызова → reopen → свежее чтение дерева, новая
   попытка в том же run (`model_run_ids ≥ 2`, событие в журнале).
3. Reopen не форкает публикацию: с draft → `REOPEN_DRAFT_EXISTS`;
   publishing → `RECONCILIATION_REQUIRED`.
4. Лимит: 3 перезапуска подготовки, четвёртый → `REOPEN_LIMIT`.

## C. Отказы и права (обязательные проверки задания)

| Проверка                      | Где                                                                               | Результат                                                |
| ----------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Повтор запроса задачи         | code-agent.test.ts `idempotent replay`                                            | тот же run по `client_request_id`, конфликт digest → 409 |
| Рестарт сервера               | store.recover → failed/INTERRUPTED; reopen продолжает задачу                      |
| Смена версии/дрейф SHA        | `GITHUB_BASE_CHANGED` до любой записи; repair `STALE_CHECK`                       |
| Отзыв доступа во время записи | policy revoke → `POLICY_REVOKED`/fence-тесты                                      |
| Отмена во время исполнения    | cancel проверяет check; reopen после settle                                       |
| Потерянный ответ GitHub       | `losePrResponse` → `uncertain` + read-only reconcile                              |
| Идемпотентность публикации    | повтор publish → 409, POST-счётчик GitHub не растёт                               |
| Чужой владелец                | GithubDraftStore/owned() → 403/404                                                |
| Повреждённый patch            | tool-runtime diff test `applies nothing...` → PATCH_POSITION, ничего не применено |
| Большой diff                  | лимиты 200 КБ/20k строк/128 hunks/8 файлов до применения                          |
| Чужой путь                    | PATCH_PATH (shadow, NFKC-алиасы, .github/, credentials)                           |

## D. Live Draft PR (внешний, модель не подключена — по построению)

`apps/api/test/code-agent-live-github.acceptance.ts` (не прогон в этой среде):

```
COSCODE_LIVE_GITHUB_APPROVE=<owner>/<test-repo>:<base-branch>
[COSCODE_LIVE_GITHUB_BASE_SHA=<40-hex>]
GH_TOKEN=... CODE_AGENT_TEST_IMAGE=<pinned sha256 image>
node --import tsx --conditions=development apps/api/test/code-agent-live-github.acceptance.ts
```

Скрипт требует: назначенный владельцем репозиторий/ветку (approval-переменная),
layout тестового репозитория (README.md, src/add.mjs, src/add.test.mjs),
docker+pinned image, отказ от повторного прогона (mkdir recursive:false),
одну публикацию, дубликат publish → 409, неизменность main и README.
На выходе: receipt.json с input/output SHA, PR, github-requests.json.
Отчёт прошлой волны: старая live-ветка 404; ожидается новый тестовый
репозиторий от владельца. Публикация в рабочий репозиторий запрещена.

## Границы честности

- Реальные: GithubIntegration против api.github.com (только в live-скрипте),
  local git fixture, реальный ModelGateway/ManagerService, WorkDAG-независимый
  изолированный исполнитель (в API-тестах — синтетический runner, в OCI —
  отдельные tests).
- Fixture: GitHub-транспорт в unit-тестах, модель-адаптер в API-вертикали.
- Не проверено live: внешний Draft PR, реальная модель в этом контуре
  (нет .env), OCI-исполнение (нет docker).
