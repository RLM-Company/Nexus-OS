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
