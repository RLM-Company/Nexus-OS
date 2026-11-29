# INTEGRATION — 05_OPENCODE Koscode completion

## Изменённые production-файлы

- `apps/api/src/code-agent/service.ts` — метод `reopen` + attempt-scoped
  ключ идемпотентности в `guarded()`.
- `apps/api/src/code-agent/routes.ts` — `POST .../code-agent/:id/reopen`.
- `apps/api/src/code-agent/store.ts` — опциональные поля `reopen_count`,
  `patch_diagnostic | undefined` (добавочные, без миграции: состояние
  хранится в `state_json`, миграции не требуются).
- `apps/web/src/app/code-agent/page.tsx` — кнопка reopen + тексты ошибок.

## Общие файлы

Не менялись: `app.ts`, `server.ts`, contracts, lockfile, миграции.
Регистрация маршрута добавлена внутрь существующего
`registerCodeAgentRoutes` — новых точек подключения нет.

## Конфликты с соседями

- GitHub OAuth/transport — OC2: статический bearer transport не переписывался.
- Native/desktop executor — OC3: `configuredCodeAgentExecutor` не менялся.
- Developer API — Codex: не затронут.
- Прошлая волна 11_OPENCODE: продолжение той же зоны; старая оболочка
  `/github` adapter и отдельная навигация #704 сохранены.

## Команды проверки

```
cd apps/api && ../../node_modules/.bin/vitest run test/code-agent.test.ts test/code-agent-workbench.acceptance.test.ts test/github-integration.test.ts test/code-agent-view.test.ts test/code-proposal-input.test.ts test/code-agent-github-tree.test.ts
cd packages/tool-runtime && ../../node_modules/.bin/vitest run test/code-agent-diff.test.ts test/code-agent-workspace.test.ts test/code-agent-result.test.ts test/code-agent-sidecar.test.ts
cd apps/web && ../../node_modules/.bin/vitest run src/app/code-agent
NODE_OPTIONS=--max-old-space-size=4096 node_modules/.bin/tsc -p apps/api/tsconfig.json --noEmit
NODE_OPTIONS=--max-old-space-size=4096 node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit
NODE_OPTIONS=--max-old-space-size=4096 node_modules/.bin/tsc -p packages/tool-runtime/tsconfig.json --noEmit
```
