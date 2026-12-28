# B1–B7 · совместная локальная приёмка

База до накопленных изменений — `18d607a07ca785a15e62412027fe819d4962b663`. Все семь блоков вошли в `1f2dbb1edceabab267dd7876f1c92bac299e8ad4`. Проверки ниже относятся к локальному кандидату с дополнительными исправлениями. Для артефактов сохранять фактический SHA из `git rev-parse HEAD`, идентификатор Next из `apps/web/.next/BUILD_ID` и результат каждого запуска. Не переносить результаты на другой коммит.

## Что проверять

| Блок                    | Критерий локальной проверки                                                                                                                                           | Что остаётся подтвердить отдельно                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| B1 · внешнее действие   | Проект и инициатор совпадают с предложением. Смена варианта или разрешения сбрасывает согласие. После потери ответа виден сохранённый результат без повторной записи. | Выделенный аккаунт, одна разрешённая запись и независимая сверка в сервисе.                               |
| B2 · подбор действий    | Лимит восьми действий учитывает другие подключения. Конфликт и отзыв исключают автоматическую повторную запись.                                                       | Подбор из фактической схемы сервиса и работа с его разрешениями.                                          |
| B3 · Koswork            | Письмо, материалы встречи, согласование, отмена, восстановление после разрыва.                                                                                        | Тестовая почта и календарь, подтверждение события и напоминания на устройстве.                            |
| B4 · Stars              | Иерархия, отзыв доступа, замена исполнителя, карта задач и доступ только к выбранной попытке.                                                                         | Два раздельных аккаунта и разрешённое подключение в рабочей среде.                                        |
| B5 · Deep Research      | Ссылки на фрагменты, расхождения, повторная проверка прав при экспорте.                                                                                               | Живой поиск и разрешённые документы из разных источников.                                                 |
| B6 · Koscode            | Локальный Git, ограниченный diff, красный тест и исправление, один имитированный Draft PR. Отдельно потеря ответа после коммита, создания ветки и PR.                 | Контейнерный исполнитель, проверенная правка и подтверждённая публикация в тестовом GitHub.               |
| B7 · документы и навыки | Повторное открытие в другом чате проекта, конфликт версий, происхождение, отключение, перенос без секретов и полномочий.                                              | Реальные пользовательские сценарии с разными тестовыми профилями и проверка обновления на целевом стенде. |

Дополнительные условия приведены в [сценариях интеграций](INTEGRATION_REHEARSAL_2026-12-26_RU.md). Публичный выпуск требует отдельной приёмки на сервере.

## Дефекты и совместимость

- Одиночное действие без операции чтения теряло статус при повторном открытии. Новые решения связаны с конкретным предложением. После отправки сохраняется результат операции. Без независимого чтения карточка предлагает проверить запись в самом сервисе. Старым операциям без такой связи статус задним числом не приписывается.
- Чат и настройки сверяют проект, режим, задачу, подключение, операцию, поколение разрешения и варианты до отображения полей. При несовпадении пользователь заново открывает актуальное предложение. Метаданные проекта не меняют контрольную сумму плана, который проверяет Stars. Обновлять API и веб из одного коммита. Старый API без идентификатора проекта или поколения не пройдёт проверку новой карточки.
- Заголовок синтетического PEM в исходном коде теста блокировал проверку секретов. Тест собирает четыре варианта в памяти. Проверка репозитория продолжает блокировать буквальный заголовок, включая случай, когда он остался только в индексе Git.

## Порядок запуска

Использовать чистую рабочую копию, пустую тестовую среду и локальные порты. Проектные тесты запускают искусственные сервисы самостоятельно. Рабочие ключи, данные пользователей и разрешения на внешние действия для этих команд не нужны. Для Windows использовать штатный загрузчик `scripts/windows-node-user.cjs`. При наличии локального Forma указать каталог пакета в `KOSMORA_FORMA_RUNTIME_ROOT`.

```powershell
$env:MODEL_PROVIDER = "mock"
$env:KOSMORA_MEDIA_PAID_ENABLED = "false"
$env:KOSMORA_E2E_PRODUCTION = "1"
$env:COSMORA_API_ORIGIN = "http://127.0.0.1:3100"
$env:NEXT_TELEMETRY_DISABLED = "1"
$env:NODE_OPTIONS = "--require=" + (Resolve-Path scripts/windows-node-user.cjs).Path
pnpm --filter "@cosmora/api..." --workspace-concurrency=1 run build
pnpm --dir apps/web build
$build = (Get-Content apps/web/.next/BUILD_ID -Raw).Trim()
pnpm test:secrets
pnpm check:secrets
node --test scripts/send-connector-order.test.mjs
```

Далее выполнить группы по одной. При ошибке сохранить журнал и остановить приёмку. Выборки покрывают изменённые тесты семи блоков и смежные сценарии. Они не заменяют полный CI репозитория.

```powershell
pnpm --dir apps/api exec vitest run test/custom-connector- test/service-chat-tools.test.ts test/service-catalog.test.ts test/service-oauth.test.ts test/service-integrations.test.ts test/mail-meetings.test.ts test/work-dag.test.ts test/stars-agent-context.test.ts test/stars-authority.test.ts test/stars-collaboration-07.test.ts test/stars-mission.test.ts test/stars-org-config.test.ts test/stars-real-team.test.ts test/stars-case-recall.test.ts test/stars-senders.test.ts test/stars-shared-access.test.ts test/research-project-documents.test.ts test/research-report-export.test.ts test/research-synthesis.test.ts test/artifact-context-research.test.ts test/chat-skills.test.ts test/owner-skill-creations.test.ts test/owner-skills.test.ts test/work-skills.test.ts test/canvas-api.test.ts test/canvas-privacy.test.ts test/skill-insights.test.ts test/code-agent-workbench.acceptance.test.ts test/code-agent.test.ts test/code-agent-view.test.ts test/code-agent-github-tree.test.ts test/github-issues.test.ts --maxWorkers=1
pnpm --dir packages/db exec vitest run test/agent-team-run-store.test.ts test/policy-store.test.ts test/context-memory.test.ts test/memory-research-continuity.test.ts test/owner-skill-origins.test.ts test/owner-skill-origin-migration.test.ts test/canvas-artifact-store.test.ts --maxWorkers=1
pnpm --dir packages/core exec vitest run test/stars-agent-memory.test.ts test/stars-full-scenario.test.ts test/stars-lifecycle-core.test.ts test/stars-mission.test.ts test/research- test/document-library.test.ts --maxWorkers=1
pnpm --dir apps/web exec vitest run src/app/chat-tab-documents.test.ts src/app/chat-tab-materials.test.ts src/app/skills src/app/canvas-editor src/app/code-agent src/app/custom-integrations src/app/research-workspace --maxWorkers=1
pnpm --dir packages/tool-runtime exec vitest run test/connector-registry.test.ts test/http-connector.test.ts test/policy-condition-authority.test.ts test/tool-runtime.test.ts test/fixture-service-adapters.test.ts test/code-agent-workspace.test.ts test/code-agent-diff.test.ts test/code-agent-forma-check.test.ts test/forma-check-result.test.ts --maxWorkers=1
pnpm --dir apps/web exec playwright test -c playwright.acceptance.config.ts e2e/connector-rehearsal.spec.ts e2e/connector-import-selection.spec.ts e2e/connector-order-events.spec.ts e2e/custom-connector-builder.spec.ts e2e/integrations-catalog.spec.ts e2e/mail-meeting.spec.ts e2e/stars-workspace.spec.ts e2e/research-project-documents.spec.ts e2e/code-agent.spec.ts e2e/b7-project-continuity.spec.ts e2e/personal-tools.spec.ts e2e/chat-tabs.spec.ts e2e/skills-library.spec.ts e2e/chat-skills.spec.ts e2e/canvas-editor.spec.ts e2e/project-materials.spec.ts e2e/chat-memory.spec.ts --workers=1 --retries=0
```

Сценарий браузера с временным Git требует отдельной тестовой среды. Он пропущен в общей группе по умолчанию. Засчитывать его один раз, только после успешного запуска из Vitest на том же идентификаторе сборки. Обёртка Vitest повторяет существующий тест Koscode. Она не прибавляет ещё один уникальный сценарий.

```powershell
$env:KOSCODE_RUN_BROWSER_FIXTURE = "1"
$env:KOSCODE_E2E_BUILD_ID = $build
pnpm --dir apps/api exec vitest run test/code-agent-workbench.acceptance.test.ts --maxWorkers=1 -t "runs task" --reporter=verbose
if ((Get-Content apps/web/.next/BUILD_ID -Raw).Trim() -cne $build) { throw "Сборка изменилась" }
```

Проверку с устаревшим идентификатором выполнять с `--list` через `playwright.code-agent.config.ts`. При неверном значении конфигурация должна отклонить запуск до старта сервера. Без фиксации идентификатора самостоятельный production-прогон Koscode по-прежнему собирает веб сам.

## Обновление и откат

Собрать API с зависимостями также в отдельной чистой копии `18d607a07`. Путь к ней указать в `$previous`. Для новой пустой папки отчёта использовать `$output`. С чистым индексом запустить штатную проверку.

```powershell
node scripts/rehearse-release.mjs --expected-sha (git rev-parse HEAD) --rollback-root $previous --report-dir $output
```

Миграции 0140–0143 добавляют проверку аккаунта, приём заказов, встречи Koswork и происхождение навыков. Для отката нужна копия базы предыдущей версии. Сохранить и снимок после обновления для разбора более новых записей. Успех репетиции означает восстановление синтетических данных в локальной SQLite. Откат рабочей базы, файлов и настроек VPS требует отдельной копии и сверки на целевом сервере.
