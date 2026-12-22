# Протокол проверки Creative Tools

База `6d93501af1a25a9f643299d70516864d6706c9bb`. Начальная редакция кода в этом протоколе — `96a5d8d14eb42a5b3d11e931889a77eae815dbeb`. Доказательства относятся к указанным сценариям. Финальный статус GitHub Actions следует сверять с SHA головы PR.

## Как воспроизвести

Запуск из корня с установленными зависимостями и Chromium. В чистой копии предварительно собрать пакеты workspace по инструкции репозитория.

```powershell
pnpm.cmd --filter @cosmora/web exec vitest run --maxWorkers=1 src/app/studio-agent-drafts.test.ts src/app/composer-draft-storage.test.ts src/app/office-draft-storage.test.ts src/app/canvas-editor src/app/presentations
pnpm.cmd --filter @cosmora/api exec vitest run --maxWorkers=1 test/presentation-canvas.test.ts test/presentations.test.ts test/presentation-work.test.ts test/canvas-api.test.ts test/canvas-privacy.test.ts
pnpm.cmd --filter @cosmora/web exec tsc --noEmit --pretty false
pnpm.cmd --filter @cosmora/api exec tsc --noEmit --pretty false
$files = git diff --name-only 6d93501af1a25a9f643299d70516864d6706c9bb HEAD
$source = $files | Where-Object { $_ -match '/(src|test)/.*\.tsx?$' }
pnpm.cmd exec eslint $source
node node_modules/prettier/bin/prettier.cjs --check $files
pnpm.cmd --filter @cosmora/web exec playwright test --workers=1 --retries=0 --reporter=list e2e/research-canvas.spec.ts e2e/skills-menu.spec.ts e2e/media-focus-visible.spec.ts e2e/composer-handoff.spec.ts e2e/owner-ui-media.spec.ts
```

Локальный прогон Windows использует временную копию конфигурации с флагом `-c playwright.creative-local.config.ts`, парой loopback-портов 3417/3418, разработческой сборкой и отдельной SQLite на запуск. Для местного запуска dev-сервера время старта составляет до 480 с, теста до 120 с и ожидания до 35 с. В репозитории и в CI остаются стандартные тайм-ауты. На стенде разработки нет повторных попыток. Для локального pnpm использовалось существующее хранилище зависимостей.

## Результаты

- TypeScript web и API, ESLint по изменённым файлам исходников и тестам API, Prettier по всему изменению и проверка пробелов Git прошли локально.

- Chromium — **35/35** за 8,3 минуты, один worker, без повторов на `96a5d8d14`. Из них 10 проверок передачи из чата, 13 Research/Canvas, 7 меню навыков, 4 оболочки и медиа, 1 фокуса клавиатуры.
- Повторная проверка скачанных файлов независимыми библиотеками python-docx, python-pptx и csv прошла. В двух DOCX и одном PPTX разобраны 22 части XML и подтверждены 15 внутренних связей. Строки отчёта, ссылка, правка в слайде и текст со спецсимволами сохранились. В CSV потенциальная формула начинается с апострофа.

- Web, Vitest — 99/99 в 17 файлах. Текст агента, изоляция профиля, очистка при смене приватности, восстановление, Canvas, презентации. Повторено на финальном коде.
- API, Vitest — 24/24 в 5 файлах. Создание, повторная передача после правки, устаревшие ревизии, владелец, удаление, длинный Unicode-текст, прежний импорт Work и права Canvas.
- Предыдущий общий браузерный запуск — 32/33. Оба запроса с фиксированным портом в тесте меню исправлены. В ходе повторения после сна Windows обнаружена отдельная воспроизводимая проблема при открытии чата после медиа. Исправлен приоритет навигации. Сохранены утверждения о конфиденциальности и проверка обоих типов черновика.
- Два последовательных повтора запоздалого ответа и передачи в слайды — 4/4. Экспорт DOCX проверяет `word/document.xml`, PPTX проверяет `ppt/slides/slide1.xml`. Включены исходная ссылка, спецсимволы и изменения пользователя. Для CSV сверяются фактические строки.

## Условия

Данные синтетические. Браузер работает с тестовым API. Генерация, внешние сервисы, реальная оплата, рабочий VPS и пользовательские данные не задействованы. Локально рассмотрены снимки меню, документов и слайдов на ширине 390 и 1440, окна переноса и подготовки изображения. В браузерных тестах снимки и примеры сохраняются через `testInfo.outputPath`. Личные пути и трассы в репозиторий не добавляются.

Применены локальные правила продукта и доступные навыки интерфейса и Playwright. Отдельных установленных навыков design-systems, motion-design и ui-ux-pro-max в этой среде не было.

## Дополнительный прогон и коррекция после CI

На [1879cd9a2](https://github.com/RLM-Company/Nexus-OS/commit/1879cd9a254f7157761170e71978655ed775abf7) отдельная серия из files-canvas-workflow, office-range, studio-data-workbench, studio-data-xlsx-import и tables-v2-acceptance прошла 18/18. Независимое чтение двух загруженных обратно книг через openpyxl подтвердило четыре листа, вывод значений 42 и 84, формулы SUM и MIN, форматирование, типы и ведущие нули.

Из следующих 40 локальных сценариев 38 прошли, один был пропущен по условию изолированного HTTP-адаптера (сам адаптер [проверен в CI](https://github.com/RLM-Company/Nexus-OS/actions/runs/51085418416/job/157741222171)), один завершился без заголовка people.csv. В трассе выбор файла произошёл до завершения загрузки профиля. Успешные сценарии включали 3D с подставным мостом, галерею, повторное открытие медиа и большие документы. Серия не считается полностью зелёной.

В [четвёртой группе CI](https://github.com/RLM-Company/Nexus-OS/actions/runs/51085418416/job/157741222018) два сценария Sound прошли только после повтора. На исходном коде принудительно задержанная загрузка воспроизвела раннее появление обеих форм Sound и Music. Теперь проверяется готовность редакторов по единому списку навыков и прямым ссылкам на звук и музыку. Старый запрос загрузки не может сбросить признак ожидания нового. Регрессионный тест удерживает ответ во время проверки и освобождает его в finally. Проверки платного согласия, чтения истории, числа запросов и скачанного текста сохранены.

```powershell
pnpm.cmd --filter @cosmora/web exec playwright test --workers=1 --retries=0 --reporter=list e2e/media-hydration.spec.ts e2e/media-job-recovery.spec.ts e2e/studio-files.spec.ts -g 'waits for the workspace|Sound blocks paid speech|Sound restores a paid transcription|parses quoted multiline CSV' --repeat-each=2
```

Статус полного повторного CI привязан к актуальной голове [PR #1094](https://github.com/RLM-Company/Nexus-OS/pull/1094/checks). Результаты предыдущей ревизии в него не переносятся.

### Статус при медленном открытии проекта

На `183a8d303` 12/12 локальных проверок из команды выше прошли без автоповторов. [Пятая группа CI](https://github.com/RLM-Company/Nexus-OS/actions/runs/51091785491/job/157763457138) обнаружила отдельную регрессию. Пока загружался проект, статус находился вне именованной области «Анализ файлов». Оболочка раздела и статус теперь доступны при загрузке, а форма появляется после подтверждения контекста. Исходный тест проекта сохранён. Для совместной проверки добавить в команду выше файл `e2e/project-tables.spec.ts` и альтернативу `Studio waits for its project` в выражение `-g`.
