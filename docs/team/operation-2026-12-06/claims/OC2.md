# OC2 Koscode claim — 2026-12-06

Владелец: OpenCode 2 (OC2). Зона: `apps/api/src/code-agent/`, `apps/web/src/app/code-agent/`, GitHub-процесс Koscode, редактор изменений, исполнитель кода, профильные контракты.

Не забираю: общий компьютер/браузер (DS2), геометрию и внутренности Forma (OC4), общую авторизацию внешних интеграций (DS3).

База: `origin/main` `90adb284a11a3930f2e5b9e7cef58971d04a36ba`.
Ветка: `team/oc2-koscode-20261206`. Worktree: `Nexus-OS-koscode-1206`.

## Выбранный срез

Восстановление незавершённой сессии редактора: несохранённые правки должны переживать перезагрузку страницы и возвращаться только для того же `run + proposal_hash + review_hash`, с честным конфликтом при несовпадении версии.

Причина: `sessionDrafts` в `page.tsx` — `useRef(new Map())`, теряется при reload; кнопка «Загрузить сохранённые правки» работает только в рамках живой страницы.

## Затрагиваемые файлы

- `apps/web/src/app/code-agent/page.tsx` (только зона OC2).

Общие app.ts/server.ts/contracts/migrations/lockfile/CI не изменяются без отдельного запроса.
