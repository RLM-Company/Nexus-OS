# CHECKPOINT — 05_OPENCODE Koscode completion

- base: `132e609d7c6c47b13097437e3b56fe2bb5187ed7`
- branch: `completion/koscode-20261128`
- worktree: `C:\Users\Александр\Documents\Codex\2026-11-28\kosmora-oc5-koscode-completion`

## Сверка петли с прошлой поставкой (11_OPENCODE)

- Поставлено ранее: view-проекция, redaction-тесты, workbench-приёмка
  (полная петля до одного Draft PR на fixture-транспорте), Draft PR #701 с
  post-publication CI фиксами без второго PR.
- Не поставлено: живой внешний Draft PR (нет выделенного репозитория;
  старая live-ветка `ops/coscode-live-base-2026-11-12` → GitHub 404;
  docker отсутствует локально).

## Срезы этой волны

1. `74f89f66` — reopen отменённых/прерванных задач без форка публикации +
   attempt-scoped идемпотентность + UI. Найден и закрыт реальный дефект:
   после reopen guarded-операции падали `RECOVERY_REQUIRED` (ключ не учитывал
   попытку).
2. `b8f789e3` — live-приёмка параметризована под выделенный владельцем
   тестовый репозиторий (approval-переменная + опциональный base pin),
   удалён мёртвый захардкоженный SHA.
3. `e3cb6a1f` — тест атомарности: повреждённый multi-file патч не применяется
   частично (позиция не «чинится» парсером).

## Проверки (фактические прогоны этой волны)

- `apps/api`: code-agent.test.ts — 112 passed / 1 skipped;
  workbench+github+view+proposal-input+tree — 55 passed.
- `packages/tool-runtime`: code-agent-diff.test.ts — 40 passed.
- `apps/web`: code-agent suite — 16 passed.
- typecheck (NODE_OPTIONS=4096): apps/api, apps/web — чисто.
- eslint изменённых файлов — чисто.

## Живые блокеры (не обходятся)

- Выделенный тестовый репозиторий RLM-Company и его ветка — не назначены.
- `GH_TOKEN` и pinned OCI-образ (`CODE_AGENT_TEST_IMAGE`) — не заданы;
  docker в среде отсутствует.
- `.env` с провайдером модели в worktree нет — модельный сценарий финальной
  приёмки выполняется fixture-вертикалью (реальный gateway/ManagerService,
  детерминированный адаптер); живой прогон с qwen3.8-flash ожидает среду.

## Следующий шаг

SCENARIOS/DELIVERY/INTEGRATION docs, затем прогон полного набора и PR.
