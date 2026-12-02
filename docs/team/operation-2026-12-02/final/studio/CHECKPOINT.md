# Studio · final/studio

Основа `8ab1c57a6c4b2fc8be739d125846a5f8c652067f`, проверенный кандидат #751, с принятыми #722 и #746. Маска остаётся в контракте `mask_base64` и `source_sha256`.

| Сценарий      | Что проверяется                                                                                                                                                                                                                                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Изображения   | Штатный редактор маски, хеш исходника, реальные PNG-байты через multipart, восстановление после потери подтверждения, общий MediaService чата и Studio. Новые результаты получают фактические размеры. PNG с неверным CRC отклоняется без повтора. Сравнение работает с исходником и с выбранной записью из истории. |
| Видео         | Сохраняемый выбор готового клипа принятой версии сцены. Сервер сверяет владельца, версию, наличие и хеш файла. При нескольких дублях требуется выбор. Три MP4-клипа собраны FFmpeg в порядке сцен. Отмена или перезапуск сборки сохраняет клипы.                                                                     |
| Sound и Music | Раздельные операции музыки, эффектов, озвучки и расшифровки. Загрузка файла для расшифровки использует тот же журнал, согласие и ключ повтора. Сохранённый текст скачивается как TXT. WAV и MP3 независимо декодированы FFmpeg.                                                                                      |
| Презентации   | Work → редактируемая презентация → PPTX. Адресная правка таблицы, визуала и заметок, хеш вставленного изображения. XML первого слайда и заметок совпадает в двух выгрузках.                                                                                                                                          |
| Sites         | Дополнительные страницы в текущем адресном проекте, навигация между ними в экспортированном сайте, адаптивный просмотр. Реальная офлайн-проверка переходов, обязательного поля и GET-формы. ZIP содержит инструкции статического размещения.                                                                         |
| Games         | Браузерный проект запускается и сохраняет версии. Из того же сохранённого quiz экспортируется редактируемый Godot 4 ZIP. Проверены ошибка повреждённого `quiz.json`, исправление, повторный запуск и сборка PCK.                                                                                                     |

## Команды

```bash
pnpm --filter @cosmora/api... --filter @cosmora/web... install --frozen-lockfile
pnpm --filter @cosmora/api typecheck
pnpm --filter @cosmora/web typecheck
pnpm --filter @cosmora/web^... build
pnpm --filter @cosmora/web build
KOSMORA_STUDIO_PROOF_DIR=/tmp/studio-proof pnpm --filter @cosmora/api exec vitest run \
  test/media-api.test.ts test/media-routes.test.ts test/media-durable-lifecycle.test.ts \
  test/media-acceptance-integration.test.ts test/chat-images.test.ts test/image-editing.test.ts \
  test/general-chat-background-run-coordinator.test.ts test/studio-creative.test.ts \
  test/presentations.test.ts test/presentation-history.test.ts test/presentation-work.test.ts \
  test/games-sites-edits.test.ts
KOSMORA_E2E_PRODUCTION=1 KOSMORA_E2E_CHROMIUM_EXECUTABLE=/tmp/chromium \
  pnpm --filter @cosmora/web exec playwright test -c playwright.acceptance.config.ts \
  e2e/image-editing.spec.ts e2e/media-job-recovery.spec.ts e2e/studio-creative-media.spec.ts \
  e2e/studio-music.spec.ts e2e/presentation-work.spec.ts e2e/presentation-editing.spec.ts \
  e2e/presentation-visuals.spec.ts e2e/sites-workbench.spec.ts e2e/games-sites-acceptance.spec.ts \
  e2e/games-workbench.spec.ts e2e/game-development.spec.ts
godot --headless --path /tmp/exported-quiz -- --studio-smoke
godot --headless --path /tmp/exported-quiz --export-pack Linux /tmp/studio-quiz.pck
godot --headless --main-pack /tmp/studio-quiz.pck -- --studio-smoke
git diff --check
node scripts/check-secrets.mjs
```

## Границы

- API и браузерные проверки используют локальные синтетические данные и транспорт провайдеров. FFmpeg и Godot запущены локально. Живой вызов с оплатой требует отдельного доступа и согласия.
- Текущий видеомаршрут принимает текст. Облачный путь с изображением требует согласованного входа для GCS и отдельной проверки провайдера.
- Сайт готов для статического размещения. Приём заявок требует настроенного обработчика. В этой проверке форма делает локальный GET.
- Godot-путь передаёт исходники викторины и пакет ресурсов. Windows-исполняемый файл и запуск через клиентскую среду №4 требуют доступного нативного маршрута. Пользовательские исходники не запускаются на сервере приложения.
