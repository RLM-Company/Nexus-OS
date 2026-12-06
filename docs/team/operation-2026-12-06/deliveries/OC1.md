# OC1 — доставка 6 декабря 2026

- **ID:** OC1
- **Branch:** `team/oc1-core-work-20261206`
- **Base:** `main` `6e0b9255039b0dc0df55b1def3e871ae7021faf6`
- **Worktree:** `C:/Users/Александр/.local/share/opencode/worktree/9ff80c/oc1-core-work-20261206`
- **Claims:** `docs/team/operation-2026-12-06/claims/OC1.md`

## Цель

Довести обычную Kosmora и рабочий Koswork до цельного пользовательского
процесса: задача → выполнение → проверенный результат → продолжение после
сбоя/возвращения. Не создавать второй планировщик, список задач или систему
проектов.

## Карта реально работающих сценариев (не переписано)

| Сценарий                                                          | Реальный код                                                                                          | Тест                                                                                     | Статус     |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------- |
| Koswork plan → draft → review → publish                           | `manager-work-coordinator.ts`, `manager-work-store.ts`                                                | `manager-work.test.ts`                                                                   | 97/97 PASS |
| План, шаги, ожидание, время, таймеры                              | `work-runtime/index.ts`, `chat-task-plan.ts`, `work-manager-progress.tsx`, `chat-task-plan-panel.tsx` | `chat-task-plan.test.ts`, `work-timeline-card.test.tsx`, `task-runtime-evidence.test.ts` | PASS       |
| Уточняющий вопрос (обязательный/необязательный, один ответ)       | `supplier-work-input.ts`, `clarification-card-state.ts`, `manager-work-panel.tsx`                     | `clarification-card-state.test.ts`, `manager-work.test.ts`                               | PASS       |
| Подтверждение публикации, отмена, пауза, resume                   | `manager-work-coordinator.ts`, `GuardedToolRuntime`                                                   | `manager-work.test.ts`, `work-step-cancel.spec.ts`                                       | PASS       |
| Проверенный скачиваемый файл, адресная правка результата          | `work-runtime-routes.ts`, `manager-work-store.ts`, `games-sites-edit-routes.ts`                       | `manager-work-result-acceptance.test.ts`, `games-sites-edits.test.ts`                    | PASS       |
| Восстановление после перезагрузки без повторного внешнего эффекта | `manager-work-store.ts recover`, `work-runtime-store.ts`                                              | `manager-work.test.ts`, `work-runtime-store.test.ts`, `work-progress-refresh.spec.ts`    | PASS       |
| Изоляция двух владельцев и проектов                               | `projectAccess`, owner-scoped queries                                                                 | `projects.test.ts`, `chat-workspace.test.ts`, `work-runtime-store.test.ts`               | PASS       |
| Профиль: имя, обращение, род ассистента, сохранение на сервере    | `account-settings/`, `personal-settings/page.tsx`, `profile-onboarding-core.ts`                       | `account-settings.test.ts`, `profile-onboarding-core.test.ts`                            | PASS       |
| Проекты: создание, перенос чата, общие материалы/память           | `app.ts`, `project-materials-routes.ts`, `project-memory-routes.ts`, `create-project-dialog.tsx`      | `projects.test.ts`, `project-folder-scenario.test.ts`, `chat-workspace.test.ts`          | PASS       |
| Обычный чат ↔ Koswork handoff                                     | `manager-work-routes.ts`, `chat-work-handoff.tsx`, `chat-work-progress.tsx`                           | `supplier-work-handoff.spec.ts`, `koswork-refinements.spec.ts`                           | PASS       |

## Закрытые gaps этим блоком

### 1. Профиль: потеря настроек при_conflict версии (`492e795a`)

`personal-settings/page.tsx` отправлял `expected_version`, но HTTP 409
(version conflict) превращал в общую ошибку "обновите страницу и повторите" —
введённое имя/род обращения/настройки общения терялись.

Решение:

- `api()` бросает `SettingsHttpError` со статусом и сообщением сервера;
- при 409 загружается авторитетная версия настроек, пользовательское
  намерение применяется поверх неё ровно один раз (fresh `expected_version`);
- при повторном отказе показывается честное сообщение, серверное состояние
  не перезаписывается stale-данными;
- чистые решения в `profile-save-conflict.ts` + 5 unit-тестов.

Проверки: `vitest run src/app/personal-settings` — **9/9 PASS**,
`tsc --noEmit` — PASS.

### 2. Потеря ответа при передаче поручения (`b0544558`)

`chat-work-handoff.tsx` при сетевой ошибке/таймауте сразу показывал
"Не удалось подтвердить передачу", хотя POST идемпотентен по SHA-256
(chat, message, materials), и сервер мог уже создать Work.

Решение:

- один повтор того же POST при `network`/`5xx` (гарантированно не создаёт
  второй Work из-за серверной идемпотентности);
- definite 4xx nunca не повторяется, прежние сообщения об ошибках сохранены;
- чистые решения в `chat-work-handoff-retry.ts` + 3 unit-теста.

Проверки: `vitest run src/app/chat-work-handoff-retry.test.ts
src/app/personal-settings` — **12/12 PASS**, `tsc --noEmit` — PASS.

## Команды проверок (воспроизводимые)

```
pnpm --filter @cosmora/web exec vitest run src/app/personal-settings \
  src/app/chat-work-handoff-retry.test.ts src/app/chat-task-plan.test.ts \
  src/app/clarification-card-state.test.ts src/app/profile-onboarding-core.test.ts \
  src/app/work-timeline-card.test.tsx src/app/task-runtime-evidence.test.ts
pnpm --filter @cosmora/web exec tsc --noEmit
pnpm --filter @cosmora/api exec vitest run test/manager-work.test.ts \
  test/projects.test.ts test/chat-workspace.test.ts test/account-settings.test.ts
```

Фактические результаты см. `deliveries/OC1.json`.

## Реальные незакрытые пункты

- Playwright/E2E полного пути (модель + браузер) не запускался: нет живой
  среды в этой сессии. Base E2E-спекы перечислены в матрице и не изменены.
- Нативный PC driver (DS2) и Stars (OC3) не трогались; используются их
  действующие интерфейсы.
- VPS активация не выполнялась по протоколу (пауза владельца).
- `workflows.test.ts` флакует только при параллельном прогоне с другими
  тяжёлыми тестами; отдельно 4/4 PASS. Ответственный — OC6 (workflows),
  минимальное воспроизведение: `vitest run test/projects.test.ts
test/chat-workspace.test.ts test/workflows.test.ts` под нагрузкой.
