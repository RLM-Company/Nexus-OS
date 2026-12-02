# №4 · Koscode: доказательства проверки и публикации

- BASE_SHA `1635b3370f6688b55663c78ccb97b02d0e69072d` из #739.
- Ветка `depth/04-koscode-proof-20261202`, отдельный worktree.
- Сверены `main` (`1e0cea3df2140884700421a25f4a787d78b93d03`) и #740 (`3fea3c91a9bd70ebac336ce5b85f52d052b68aff`). Изменения Koscode из #740 совпадают в #739 по рабочим файлам.
- [Стык с №1](https://github.com/RLM-Company/Nexus-OS/pull/739#issuecomment-7335446817).

## Попытки проверки

Первый прогон на настоящем временном Git показал регрессию. После успешной проверки API не возвращал исходный провал в истории. Теперь завершённые попытки отдельно сохраняют исходный SHA, версию задачи и предложения, точный diff с SHA-256, тип проверки, digest рабочего снимка, stdout/stderr, exit code и журнал executor. Для исходных прочитанных файлов показан SHA-256 байтов. Выбор другой команды отзывает согласие в интерфейсе. Сервер отклоняет несовпадающую команду с `CHECK_COMMAND_CHANGED` до обращения к GitHub.

```bash
KOSCODE_FIXTURE_REPORT="$PWD/fixture-receipt.json" pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts test/code-agent-view.test.ts --maxWorkers=2
```

Живой запуск ожидает назначенного sandbox, исходного SHA, разрешённой модели и отдельного разрешения на один продуктовый Draft PR.

## Сквозная петля и GitHub

Chromium открыл `/code-agent`, выбрал два файла временного репозитория и запустил синтетическую модель. Первая версия дала содержательное падение `baseline sum must be five`. Штатная кнопка исправления получила новую версию, автоматически повторила ту же команду, после просмотра и двух reload открылась та же задача и одна синтетическая ссылка PR. Независимые `git show` и `git diff --binary` подтвердили два изменённых файла, точные байты, родительский SHA и сохранность README. В локальном прогоне использован API sidecar с реальным Node, в CI этот же сценарий использует закреплённый OCI-образ.

- [Chromium → Git → результат](evidence/browser-git.json) содержит исходный SHA и blob, оба diff, digest, фактическую команду, stdout/stderr и exit code, Git-байты и журнал из четырёх записей адаптера.
- Отдельные потери ответа и восстановление после рестарта: [commit](evidence/commit.json), [ref](evidence/ref.json), [PR](evidence/pr.json). Сверка делает GET, затем при явном повторе дописывает только ещё не отправленный следующий шаг. Повторный обработчик возвращает ту же квитанцию. Расхождение SHA ветки или отметки предпросмотра в одноимённом PR даёт конфликт.
- Черновики файлов и unified diff остаются у выбранной задачи на время открытой вкладки. При возврате задача читается с сервера. Поздний ответ по другой задаче не меняет выбранный результат. Чужая прямая ссылка даёт 404 без diff и вывода.
- Новая команда выдаёт `CHECK_COMMAND_CHANGED`, снимок не той версии — `CHECK_SNAPSHOT_MISMATCH`, ушедшая база — `GITHUB_BASE_CHANGED`. Редактор показывает отсутствие поддерживаемых тестов, неизвестный код завершения, усечение вывода, отмену и timeout по наблюдаемому результату.

```bash
KOSCODE_PUBLICATION_REPORT_DIR="$PWD/recovery" pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts --maxWorkers=1
KOSCODE_RUN_BROWSER_FIXTURE=1 KOSCODE_FIXTURE_REPORT="$PWD/browser-git.json" pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts -t 'runs task' --maxWorkers=1
KOSCODE_WORKBENCH_OCI_IMAGE="$APPROVED_LOCAL_IMAGE_ID" KOSCODE_RUN_BROWSER_FIXTURE=1 KOSCODE_FIXTURE_REPORT="$PWD/browser-oci.json" pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts -t 'runs task' --maxWorkers=1
```

Draft PR поставки — [#748](https://github.com/RLM-Company/Nexus-OS/pull/748). Внешний блокер — одно разрешение владельца на отдельно назначенный sandbox GitHub с закреплённой моделью, веткой, исходным SHA и одним Draft PR.

## Подтверждённый OCI и защита от позднего результата

- Проверенный в GitHub HEAD `6fa71d65498d24dbc821abaeeaa5fe0846438014`. [Code sandbox isolation](https://github.com/RLM-Company/Nexus-OS/actions/runs/46816381316/job/143238930401) прошёл весь путь Chromium → Koscode API → временный Git → OCI. Исходный Git SHA `38309602c1f1329da42366f5c7f0d663de9e298e`, точный commit результата `1ca7a96ebeb2654d6cb23b918f46915996fed5ad`, Draft PR фикстуры один. Образ `sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f`.
- [Квитанция браузера и OCI](evidence/browser-oci.json) сохранила exit 1 → 0, снимки, две версии diff, stdout/stderr и фактические Git-байты. [Квитанция executor](evidence/executor-oci.json) сохранила timeout, отмену, очистку и повтор с тем же digest. Источник — [архив CI](https://github.com/RLM-Company/Nexus-OS/actions/runs/46816381316/artifacts/15572738552), SHA-256 архива `b00f52f7477ae0f7a4be173d95d7f4eb073269d7a0d9c572dcf8282eba4d5b7c`.
- Отрицательный тест позднего зелёного ответа показал, что проверка старого предложения могла выдать новый токен. После исправления ответ даёт `CHECK_PROPOSAL_CHANGED` и не выдаёт токен, даже если исходный обзор файлов совпадает. Дополнительно обновлён браузерный сценарий ручного возврата после 404: выбор другой задачи читается с сервера до показа её состояния.
- Воспроизводимые наборы — `pnpm --filter @cosmora/api exec vitest run test/code-agent-workbench.acceptance.test.ts test/code-agent.test.ts test/code-agent-view.test.ts test/code-agent-github-tree.test.ts --maxWorkers=2` и `pnpm --filter @cosmora/web exec playwright test -c playwright.code-agent.config.ts`.
- Локально 52/52 браузерных сценария в двух прогонах, плюс отдельный сквозной Chromium/Git. Первые два отказа браузерных фикстур скрыли отсутствие GET для явно выбранной «недавней» задачи. Обе проверки прошли после добавления ответа маршрута. Локальные тесты runtime — 37 passed; OCI подтверждён в CI.
- Две проверки запущены параллельно с разными digest. Более поздняя задача завершилась первой с exit 0. Исходная получила собственный exit 1 и не получила токен публикации. При отклонённом исправлении сохраняется уже вычисленный хеш предложения в исходной квитанции. Три регрессии насчёт этой квитанции прошли после исправления.
- Локально целевые API-наборы — 131 passed и один OCI skip, затем параллельный сценарий отдельно прошёл вместе с четырьмя проверками позднего результата и восстановления. Прошли типизация API и Web, целевой ESLint, сборка Web в браузерном прогоне, `git diff --check` и secret scan.
- Один следующий живой шаг — открыть `/code-agent` на согласованном стенде с разрешённым sandbox-репозиторием, веткой, исходным SHA и моделью, повторить сценарий с этими двумя файлами и независимо прочитать один созданный Draft PR. [Защищённая команда оператора из #740](https://github.com/RLM-Company/Nexus-OS/blob/3fea3c91a9bd70ebac336ce5b85f52d052b68aff/docs/team/operation-2026-12-01/breakthrough/deliveries/04/CHECKPOINT.md#назначенный-живой-запуск).
