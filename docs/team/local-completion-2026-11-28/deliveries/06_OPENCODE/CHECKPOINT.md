# 06_OPENCODE — CHECKPOINT

База: `main` `132e609d7c6c47b13097437e3b56fe2bb5187ed7`
Ветка: `completion/games-sites-20261128`
PR: [#711](https://github.com/RLM-Company/Nexus-OS/pull/711)
Head: `dfb90416` (последний push)
Worktree: `C:/Users/Александр/.local/share/opencode/worktree/9ff80c/games-sites-completion-20261128`

## Коммиты сессии

| SHA                        | Срез                                                           |
| -------------------------- | -------------------------------------------------------------- |
| 995af2c2                   | feat(games): bind runtime diagnostics to exact game.js version |
| 275d0e8e                   | feat(sites): addressable section editor, publish export        |
| 56507cd3                   | feat(games-sites): selling site task seeded from a game        |
| fcfc55e1                   | feat(games): bounded OBJ import into the v2 obj-lite model     |
| 5ac829af                   | feat(games): diagnostic returned to the agent as a repair task |
| de54696c                   | test(games-sites): owner acceptance scenarios (Playwright)     |
| 5ac829af                   | feat(games): diagnostic returned to the agent as a repair task |
| de54696c                   | test(games-sites): owner acceptance scenarios (Playwright)     |
| 2079e00c/68817efc/6a71c389 | docs(06): интерфейсы, сценарии, остаток                        |

Соседняя сессия в этом же worktree внесла `73e72ae2` + `fad13607`
(контракты site-project/game-project-v2-edits и API-маршруты адресных правок
с base_version); мои срезы построены поверх без конфликтов.

## Проверки (воспроизводимые)

```
pnpm --filter @cosmora/web exec vitest run src/app/games src/app/sites   # 49/49 pass
pnpm --filter @cosmora/web exec tsc --noEmit                             # exit 0
```

CI: PR #711, головной SHA `91f85cc7…dfb90416` — проверяется интегратором;
identity-tests pass на момент записи.

## Как запустить пользовательский путь

1. Studio → Games → выбрать активный проект → бриф → «Создать игру»
   (существующий путь, ManagerWork game_project).
2. Завершённая задача → «Открыть игру в редакторе» → правки исходников/сцены,
   «Скачать проект ZIP», восстановление ZIP.
3. Ошибка запуска → блок диагностики в редакторе: файл game.js, строка, версия
   исходника; правка помечает ошибку stale, новый запуск не затирает старый.
4. Ошибка запуска в редакторе → «Исправить ошибку агентом» → задача game_project с диагностикой (файл, строка, версия исходника, исходный бриф) → завершение → новый результат запускается, история версий сохраняется.
5. Завершённая игра → «Продающий сайт к игре» → задача сайта в том же проекте →
   раздел «Сайты» → правка разделов панели «Разделы сайта» → «Скачать сайт ZIP»
   (index.html = состояние публикации) → восстановление ZIP в редакторе.
6. v2-проект → «Импортировать модель (.obj)» → 3D-просмотр (WebGL three.js).

## Честные границы

- Web-экспорт (ZIP + index.html) — это браузерный проект, не Windows build.
  Заявленный нативный формат не заявляется; мост OC3 для нативного движка не
  создавался (не выдавать web-export за Windows build).
- Preview и публикация — разные состояния: редактор/предпросмотр всегда
  черновик, index.html из ZIP — публикация. Отдельного хостинга нет.
- Модель создания — только существующий ManagerWork путь (мок или настроенный
  провайдер); живой прогон модели в этой сессии не выполнялся.
- E2E Playwright полного пути не запускался (нет живой среды) — в остатке.
- Sandbox/CSP, отмены, лимиты и подтверждения не ослаблялись.

## Следующий шаг зоны

Прогнать полный путь в живом приложении (модель + редактор + экспорт + повторное
открытие) и закрыть несоответствия; затем Playwright-сценарий приёмки.
