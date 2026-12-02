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
