# OC4 — Games и Forma: приёмка геометрии и сквозной путь модели

- Дата: 2026-12-06.
- База: `90adb284a11a3930f2e5b9e7cef58971d04a36ba`.
- Ветка: `team/oc4-games-forma-20261206`.
- Worktree: `C:/Users/Александр/Documents/Codex/2026-12-06/kosmora-oc4-forma`.

## Цель и результат

Закрыт отдельный известный остаток: для репозитория только из `.forma`
прежний Koscode Node-runner честно возвращал `NO_SUPPORTED_CHECK_FILES`, из-за
чего публикация была невозможна. Добавлен отдельный локальный путь проверки,
где успех подтверждается **настоящим построением** закреплённого Forma 0.4.5
WASM и независимой проверкой геометрии. Runner OC2 не переписан: подготовлены
совместимый HTTP-executor и контракт квитанции, подключаемые минимальной
интеграцией через уже существующий `CODE_AGENT_EXECUTOR_URL`.

## Законченные сценарии

1. `.forma`-only snapshot → проверка:真正的 WASM build → GLB/OBJ/PNG → геометрия
   (finite coords, indices, bounds, area, open/non-manifold edges, degenerate
   triangles) → квитанция с source path/hash/bytes, tool version/integrity/wasm
   hash, geometry analysis, result, commit_binding.
2. Отказ: нет runtime, испорченный исходник (`load/import/include`), опасный
   путь, дубликат, несовпадение digest snapshot, lacks `.forma` files.
3. HTTP-executor: авторизация, PUT/GET/DELETE jobs, идемпотентный повтор,
   stale job conflict, отмена без поздней публикации результата.
4. Games: настоящий OBJ из WASM → production `importObjModel` → obj-lite
   project v2 с ограничениями 128 КиБ / 2048 вершин / 4096 треугольников →
   точное повторное открытие без потери соседних полей; испорченный OBJ отклонён.
5. Реальный автономный цикл Forma (уже существующий) проверен на установленном
   WASM: 15/15, включая исправление размера, сохранение версий, отмену/таймаут.
6. Контракт квитанции: валидация, отказ поддельного результата, старой версии
   инструмента, опасного пути, невалидной геометрии; смена исходника делает
   квитанцию недействительной (сравнение source.sha256 с текущим снимком).

## Изменения

- `scripts/check-forma-repository.cjs` — check-adapter, настоящий WASM, JSONL receipts.
- `desktop/windows/test/forma-check.test.cjs` — 5 тестов (4 фикстурных refusal + 1 real WASM).
- `scripts/forma-executor-server.cjs` — wire-compatible HTTP executor (`check: "forma"`).
- `desktop/windows/test/forma-executor.test.cjs` — auth, idempotency, stale, cancel.
- `desktop/windows/test/forma-game-import.test.cjs` — real OBJ → game project reopen.
- `packages/contracts/src/forma-check-receipt.ts` — leaf-контракт квитанции.
- `packages/contracts/test/forma-check-receipt.test.ts` — 3 теста контракта.
- `packages/contracts/package.json` — один export subpath (integration commit).
- `docs/team/operation-2026-12-06/claims/OC4.md` — claim зоны.
- `docs/team/operation-2026-12-06/shared-requests/OC4-forma-check-receipt.md` — запрос OC2.

## Проверки (точные команды и результаты)

```
KOSMORA_FORMA_RUNTIME_ROOT=<APPDATA>/Kosmora/tools/forma-0.4.5/node_modules/forma-3d
cd desktop/windows
node --test test/forma-local.test.cjs test/forma-geometry.test.cjs \
  test/forma-agent.test.cjs test/forma-chat-client.test.cjs \
  test/forma-check.test.cjs test/forma-game-import.test.cjs \
  test/forma-executor.test.cjs
→ 28 passed, 0 failed

pnpm --filter @cosmora/contracts exec vitest run test/forma-check-receipt.test.ts test/game-project-v2.test.ts
→ 4 passed, 0 failed
pnpm --filter @cosmora/contracts exec tsc --noEmit → exit 0
pnpm --filter @cosmora/web exec vitest run src/app/forma src/app/games
→ 42 passed, 0 failed
```

## Честные границы

- Forma остаётся отдельно устанавливаемым GPL-3.0-or-later инструментом; upstream
  JS/WASM не включены в дистрибутив; закреплённая версия 0.4.5 и hash-ы сохранены.
- A `.forma` check не может работать в OCI sandbox без WASM: он выполняется в
  отдельном локальном процессе на компьютере пользователя. Это не GUI acceptance и
  не подтверждение художественного качества.
- Geometrical inspection не проверяет self-intersection, материалы, прочность и
  соответствие задаче с гарантией (как и в существующем Forma-контракте).
- Все live-проверки в этой сессии — на реально установленном WASM 0.4.5; браузерные
  Forma E2E остаются синтетическим фикстурным мостом (не宣称 real WASM).
- VPS не трогался; новая версия приложения не разворачивалась.
- OC2 должен подтвердить минимальный контракт квитанции и подключить check-mode
  `forma`/HTTP-executor в Koscode runner; до этого Draft PR из `.forma`-only
  репозитория невозможен по-прежнему, но теперь есть готовый проверенный адаптер.
