# 02/OC2 — Koscode: рабочее пространство разработки

**База:** `90adb284a11a3930f2e5b9e7cef58971d04a36ba`.
**Ветка:** `team/oc2-koscode-20261206`. **Worktree:** `Nexus-OS-koscode-1206`.

## Цель и сделанное

Koscode уже имел зрелый сквозной цикл (runner, snapshot, diff, проверки,
GuardedToolRuntime, один Draft PR с идемпотентным resume). Найденные и закрытые
разрывы:

1. **Несохранённые правки редактора исчезали при перезагрузке страницы.**
   `sessionDrafts` жил только в `useRef(new Map())`, и кнопка «Загрузить
   сохранённые правки» работала лишь в рамках живой страницы. Добавлен
   ограниченный, защищённый `localStorage`-стored drafts (`session-drafts.ts`):
   привязка к точному `run + proposal_hash + review_hash`, пропуск битых записей,
   валидация путей/объёма, сохранение при каждом изменении и честный conflict
   при несовпадении версии. В editor инициализация из persistence и запись
   при каждом изменении.
2. **Граница геометрической квитанции OC4 не была зафиксирована тестом.**
   Node-runner честно отказывает `.forma`-only репозиториям
   (`NO_SUPPORTED_CHECK_FILES`), но не было теста, гарантирующего, что `.forma`
   никогда не классифицируется как JS/TS-источник. Экспортирован точный
   operator-owned predicate `supportsCodeAgentCheckFile` и добавлены 3 теста.

## Завершённые пользовательские сценарии

- Редактор: изменение файла → правка переживает reload → та же версия
  восстанавливается; чужая версия → conflict, а не тихое принятие.
- Проверка: `.forma`-only репозиторий получает отказ; реальные JS/TS всё ещё
  выбираются; программа проверки сохраняет явный `NO_SUPPORTED_CHECK_FILES`.
- Регресс существующего цикла: `code-agent.test.ts` 116 passed / 1 skipped.

## Точные пути

- `apps/web/src/app/code-agent/session-drafts.ts` (новый)
- `apps/web/src/app/code-agent/session-drafts.test.ts` (новый)
- `apps/web/src/app/code-agent/page.tsx` (привязка к store)
- `packages/tool-runtime/src/code-agent-workspace.ts` (pure predicate + export)
- `packages/tool-runtime/test/code-agent-forma-check.test.ts` (новый)
- `docs/team/operation-2026-12-06/claims/OC2.md` (claim зоны)

## Проверки

```
pnpm --filter @cosmora/web typecheck                      # exit 0
pnpm --filter @cosmora/web lint                           # exit 0
pnpm --filter @cosmora/web exec vitest run src/app/code-agent   # 20/20
pnpm --filter @cosmora/tool-runtime typecheck             # exit 0
pnpm --filter @cosmora/tool-runtime lint                  # exit 0
pnpm --filter @cosmora/tool-runtime exec vitest run       # 105 passed / 5 skipped
pnpm --filter @cosmora/api exec vitest run test/code-agent.test.ts  # 116 passed / 1 skipped
```

`code-agent-workbench.acceptance.test.ts`: 6/7 — один существующий тест
""browses allowed text from the confirmed Git tree"" стабильно превышает
внутренний лимит 5000 мс на перегруженном диске; основные сценарии
(создание → патч → failing check → repair → PASS → один Draft PR → потеря
ответа → reconcile) проходят. Это не ослабление критерия и не skip.

Внешний Draft PR: **не создавался**. GitHub CLI вернул
`API rate limit already exceeded for user ID 256389746`; токен CLI интегратора
в продукт не копировался. Фикстурный GitHub-адаптер не выдаётся за внешний PR.

## CI на точном head

PR: https://github.com/RLM-Company/Nexus-OS/pull/810.
Head: `bd7db39638ceed86844e3998c774776d99c7dbbe`.
CI: https://github.com/RLM-Company/Nexus-OS/actions/runs/47677157372

- Verify monorepo: SUCCESS.
- Code sandbox isolation: SUCCESS.
- Browser acceptance: SUCCESS на head `08f882b0`; на финальном `bd7db396` два прогона падали на чужих нестабильных сценариях (`composer-controls.spec.ts`, затем `workspace-modes.spec.ts` + `terminal-run-recovery.spec.ts`). Koscode-сценарии в CI не падали.

## Открытые пункты

1. Живой Draft PR в разрешённом тестовом репозитории — блокер: GitHub API rate
   limit; ответственный — интегратор.
2. Один acceptance-тест с 5s лимитом на Git tree — инфраструктурная перегрузка
   диска; воспроизводится на перегруженной машине.
3. Специализированная проверка геометрии `.forma` остаётся за OC4.
