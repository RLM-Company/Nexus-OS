# OC4 Desktop — INTERFACES

База: `main` `132e609d7c6c47b13097437e3b56fe2bb5187ed7`
Ветка: `completion/desktop-browser-20261128`

## Существующее (не переписывается)

- `computer-session.cjs` — цикл observe→plan→execute с `assertLive`,
  подтверждениями, серверной ре-авторизацией и result-relay receipt.
- `computer-driver.cjs` (native transport через helper PS1), `computer-workspace.cjs`
  (Koswork workspace-адаптер), `work-cycle-driver.cjs` (work-режим browser+computer).
- `browser/engine.cjs` + `device-lease.cjs` + `tab-ownership.cjs` — изолированные DOM
  контексты, device lease с human takeover; fix `5311ec02` (release lease при stale
  queued observation) присутствует в базе и покрыт тестом
  (`browser.test.cjs` — "a queued action with an obsolete observation releases the device lease").
- `executor-target.cjs` — descriptors, `authorize`, `portableCheckpoint` (до среза —
  без потребителей).
- `work-result.cjs` — one-shot result tickets, PR462 receipt projection.

## Срез 1 — executor-bridge (typed runtime bridge)

Новый файл `desktop/windows/executor-bridge.cjs`:

- `createExecutorBridge({ ownerId, workspaceId = null })` → мост:
  - `target()` — замороженный локальный дескриптор из
    `executor-target.localTarget` (capabilities, credentials всегда `{}`);
  - `authorize(action)` — сопоставляет validated action kinds из
    `computer-policy.cjs` с capability `executor-target.CAPABILITIES`
    (`OPERATION_CAPABILITY` карта): `browser_*` → `dom_read` (наблюдения) /
    `dom_input` (ввод), `workspace_*` → `files`, `browser_download` →
    `downloads`, native kinds (`open_app/open_url/open_file/focus/hover/click/
    type_text/press/scroll/drag`) → `native_focus`, observation/meta kinds
    (`observe/wait/list_apps/find_apps/ask_user/done/work_*`) → без capability;
  - возвращает bounded receipt `executor-target.authorize` + вычисленный
    `native_lease_required` (список `NATIVE_INPUT_KINDS` моста: настоящий ввод
    курсора/клавиатуры browser и native сред);
  - `checkpoint(taskId, checkpointIds, summary)` — passthrough
    `portableCheckpoint` (opaque IDs, без credentials/grants).
- Интеграция: `ComputerSession` получает опцию `executorBridge`; перед
  `driver.execute` (после `validateAction`) вызывается `authorize(action)`;
  отказ — fail-closed (`TARGET_CAPABILITY_MISSING` и др. коды executor-target).
  Мост не заменяет и не ослабляет существующие проверки: computer-policy,
  identity, lease и guard остаются как есть.
- Потребители-хосты (Stars runner boundary `packages/core/src/stars-runner-boundary.ts`,
  voice, Games) могут использовать `target()`/`checkpoint()` как typed
  дескрипторы действующего runtime; их бизнес-логика здесь не дублируется.

## Границы

- Мост не выполняет действия и не выдаёт новых прав; capability-проверка и
  bounded receipt только. Enforcement остаётся в policy/lease/session.
- `NATIVE_FOCUS_OPERATIONS` в `executor-target.cjs` не изменяются (замороженный
  контракт с тестами); мост честно вычисляет lease-требование сам.
