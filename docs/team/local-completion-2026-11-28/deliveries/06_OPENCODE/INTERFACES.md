# 06_OPENCODE — Games/Sites — фактические интерфейсы (main 132e609d)

База: `main` `132e609d7c6c47b13097437e3b56fe2bb5187ed7`
Ветка: `completion/games-sites-20261128`

## Что уже есть и работает (проверено тестами)

### Games

- Создание моделью: `POST /api/v1/projects/:id/work` с
  `output_contract.kind = "game_project"` → `manager-work-coordinator.ts`
  генерирует `kosmora.game-project.v1` (scene.html/styles.css/game.js),
  critic-резерв для game_project (строки 452–470), валидация результата (976–981).
- Редактор: `GameSourceEditor` — пофайловое редактирование (game.js / scene.html /
  styles.css / Пакет JSON), per-file undo/redo (история 40, группировка ввода 700 мс),
  diff против базовой версии, восстановление ZIP-архива экспорта.
- Запуск: `GameSourcePreview` — sandbox iframe (CSP `default-src 'none'`, worker blob),
  Worker с OffscreenCanvas, клавиатура/указатель, лимиты сообщений/времени (10 мин),
  консоль и ошибки в DOM.
- Диагностика: `game-error-diagnostic.ts` — `mapWorkerErrorToGameLine` (worker → строка
  game.js), `gameSourceVersion` (FNV-1a hash точных байт game.js), `gameErrorMessage`.
  Ошибки идут через `postMessage('kosmora-game-diagnostic')` в `GameSourcePreview`
  (строка 69 `onDiagnostic?.(...)`).
- Экспорт: `GameSourcePreview` → ZIP (project.json, scene.html, styles.css, game.js,
  index.html снимок, README.txt) через fflate `zipSync`.
  Импорт: `game-project-archive.ts` — чтение ZIP с лимитами записей, дубликаты,
  ZIP64-sentinel, размер, UTF-8 fatal, сверка project.json ↔ файлов.
- v2 (`kosmora.game-project.v2`, contracts): assets (base64, 128 КиБ), scenes,
  launch (canvas2d_worker | web3d_sandbox), obj-lite модель с инертными маркерами
  `# kosmora-transform:` / `# kosmora-render:` (rotation/scale, camera/light/color/wireframe).
- Адресные правки v2: `game-project-v2-edits.ts` — `applyV2FieldEdit` (title,
  scene_html, styles_css, game_js, launch, scene, model_transform, model_render,
  asset_add, asset_remove); результат перепроверяется контрактом; остальные поля
  байт-идентичны. `readV2Editable` — панель `v2-scene-panel.tsx`.
- 3D: `three-scene.ts` (`buildThreeScene`/`buildThreeCamera`, three.js r-pinned),
  `ThreeGameView` (WebGL), `game-3d-renderer.ts` (`parseObjLite` + Canvas 2D снимок).
- Версии/конфликт: `CanvasEditor` — сохранение версий артефакта, baseVersion,
  conflict-блок (v сервера), сравнение версий, восстановление, download.

### Sites

- Создание моделью: `output_contract.kind = "website"` → один index.html,
  `validateWebsiteDocument`.
- `site-preview.tsx`: статический sandbox preview (`sandbox=""`, CSP), переключение
  desktop/tablet/mobile, `inspectSiteSource` — проверка якорных ссылок (недостижимые
  цели), внешних ресурсов, изображений без data:-встраивания, alt, дубликатов id.
- `site-project.ts` (`kosmora.site-project.v1`): blocks (id/title/html, 64 КиБ,
  без script/iframe/form), resources (base64 png/jpeg/webp/txt), цельный html,
  `editSiteBlock` / `editSiteResource` — правка одного блока/ресурса, остальные
  байт-идентичны, результат перепроверяется.
- `site-inline-image.ts`: встраивание PNG/JPEG/WebP ≤64 КиБ в html.

## Найденные разрывы (против приёмки)

1. **Runtime-диагностика не доходит до редактора/агента.** В `canvas-editor.tsx`
   строка 1110: `<GameSourcePreview content={preview} />` — `onDiagnostic` не
   передаётся. Ошибка (файл game.js, строка, хеш версии) вычисляется, но нигде не
   отображается и не связывается с версией артефакта. Приёмка требует: ошибка ↔
   файл/версия, возврат агенту, новая версия после исправления, старый результат
   не затирает новый.
2. **Мультиблочный site-project не подключён к production.** `parseSiteProject`,
   `editSiteBlock`, `editSiteResource` используются только в своём тесте
   (`site-project.test.ts`). В `SitesWorkbench` сайт — один HTML-файл; блочный
   редактор «выбранный блок» и ресурсы недоступны пользователю, экспорт ZIP
   (project.json + html + resources) отсутствует.
3. **Игра и продающий сайт не связаны.** Модель создаёт game_project и website
   отдельными задачами; «продающий сайт к игре» (описание, ссылки на скачанный
   ZIP, разделы) не генерируется из проекта игры.
4. **Экспорт сайта** — только `download` сырого текста в CanvasEditor; готового
   «index.html для публикации» (staticSiteDocument-обёртка) и разделения
   preview/публикация в UI нет.

## Зона

Games/Sites runtime/editor/export и тематические contracts
(`game-project*.ts`, `website-document.ts`, `game-package.ts`).
Общие manager-work-routes/coordinator — минимально, отдельным integration commit.
