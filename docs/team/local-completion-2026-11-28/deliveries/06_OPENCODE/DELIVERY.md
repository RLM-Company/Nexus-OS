# 06_OPENCODE — DELIVERY

## Состояние

- База: `main` `132e609d7c6c47b13097437e3b56fe2bb5187ed7`
- Ветка: `completion/games-sites-20261128`
- PR: [#711](https://github.com/RLM-Company/Nexus-OS/pull/711) (OPEN)
- Head: `6a71c389` (полный список — CHECKPOINT.md)

## Что реально работает (проверено тестами в этой ветке)

1. **Диагностика ↔ версия** (`995af2c2`): ошибка запуска игры показывается в
   редакторе с файлом game.js, строкой и хешем версии исходника; после правки
   помечается как ошибка предыдущей версии; новый запуск не затирает старый
   результат (`bindGameDiagnostic`, `gameSourceVersionFromProject`).
2. **Адресные разделы сайта** (`275d0e8e`): панель «Разделы сайта» для
   `kosmora.site-project.v1` — правка одного раздела с байт-идентичными
   соседями и синхронным обновлением документа, неоднозначные замены
   отклоняются, добавление/удаление разделов; экспорт ZIP (project.json +
   index.html публикации + resources/) и восстановление с полной структурной
   перепроверкой (`site-project-compose.ts`, `site-project-archive.ts`,
   `SiteProjectPanel`).
3. **Продающий сайт к игре** (`56507cd3`): завершённая задача game_project →
   настоящая задача website в том же проекте (`sellingSiteGoal`, idempotency),
   результаты связаны проектом.
4. **Импорт OBJ** (`fcfc55e1`): Wavefront OBJ → инертный obj-lite с
   триангуляцией, отбрасыванием метаданных и проверкой всех границ контракта
   до попадания в проект (`importObjModel`, ввод в v2-панели).

## Проверки

- `pnpm --filter @cosmora/web exec vitest run src/app/games src/app/sites` — 49/49.
- `pnpm --filter @cosmora/web exec tsc --noEmit` — exit 0.
- CI PR #711 — проверяется интегратором; identity-tests pass.

## Способы запуска

Пользовательские пути — CHECKPOINT.md, раздел «Как запустить». Экспорт:
`kosmora-game-source.zip` (игра) и `kosmora-site-project.zip` (сайт); оба
распаковываются стандартным ZIP и повторно открываются в Kosmora.

## Не проверено / остаток

- Живой прогон модели и E2E Playwright (нет живой среды) — единственный
  незакрытый live-пункт; код и fixture-проверки не заменяют его.
- Нативный Windows build не заявлялся и не подменялся web-экспортом.
- Полный перечень — SCENARIOS.md («Остаток»).
