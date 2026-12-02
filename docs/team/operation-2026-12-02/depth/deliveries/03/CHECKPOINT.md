# №3 · Документальная поставка BIZ‑013

- Ветка `depth/03-document-work-20261202`, [Draft PR #750](https://github.com/RLM-Company/Nexus-OS/pull/750). Первый проверенный браузерный срез опубликован в `b0b95aaff30a76c38650ec393e1ed042b83ef5f8`.
- BASE_SHA `1635b3370f6688b55663c78ccb97b02d0e69072d` из #739. При начале `main` был `1e0cea3df2140884700421a25f4a787d78b93d03`, #742 был `9ef11e4c0bd7ebe1b0f2f2f7228c758df77ce604`. HEAD_SHA определяется коммитом этого файла.
- Согласование контракта источника, принятия и UI отправлено №1 и №2 в [#739](https://github.com/RLM-Company/Nexus-OS/pull/739#issuecomment-7335437605).
- Вход в браузере · Библиотека проекта → выбрать документы → «Подробный анализ» → исходное сообщение Kosmora → «Сравнить документы поставщиков в Koswork» → оригиналы DOCX/XLSX и «Завершённый анализ» → Work → ссылка поставки → редактор скачивает CSV, принимает версию и перезагружает страницу.
- Контракт · POST `/api/v1/projects/:projectId/work/supplier-handoff` принимает необязательный `document_run: { id, version, sources_sha256 }`. Снимок хранит упорядоченные ID, версии и SHA‑256 оригиналов. Work читает проверенные сохранённые партии, фиксирует их хеш, охват и число переиспользованных фрагментов; отдельный API поставки сообщает, можно ли повторно сверить источники. Миграция не нужна. Контракт принятия Work сохранил CAS.
- Исходники и изменения · `document-answer-service.ts`, `document-answer-routes.ts`, `document-library-routes.ts`, `supplier-document-run.ts`, `supplier-work-handoff.ts`, `supplier-pdf-evidence.ts`, `supplier-office-input.ts`, `supplier-work-delivery.ts`, `business-work-reports.ts`, существующая форма Kosmora и панель поставки. Квитанция различает буквальные поля, расчёты и неподтверждённое. Для PDF сохраняется буквальный фрагмент индекса и его координата, OCR-конфликт остаётся неподтверждённым. Разные валюты остаются в своих валютах.
- Браузер · 7/7 в `supplier-office-handoff.spec.ts` и `document-answer-retry.spec.ts`. Прямой Office, PDF из ZIP и сохранённый анализ из UI. В связанном прогоне 2 страницы PDF, распознана первая, пустая вторая явно обозначена, 1 партия. Повреждённый CRC и Unicode-имя вложенного PDF проверены. Первая попытка отклонена по неподтверждённой цитате. Один ответ на повтор потерян, две вкладки получили один ID устойчивого повтора. Устаревший снимок вернул 409, отозванный источник и прямое скачивание 404. Прежняя поставка и принятие пережили reload, в отчёте указаны недоступный источник и поля для повторной сверки. Независимая сверка читает OOXML, скачанный CSV, вложенный ZIP, NDJSON и повторно запускает Tesseract на байтах PDF. Из F2 прочитано `19 700`, артикул `00123`, из H2 в CSV дата `01.12.2026`, из I2 «кроме доставки», из F5 формула без вычисленного значения. В CSV по расчёту `19700`, полный итог пуст. Второй участник принял 6 → 7; повтор 200, другой актор со старой версией 409, лишённый роли 404.
- Локальный API и исполнитель · 760 540 байт, 576 PDF-страниц, 578 фрагментов, 50 партий. Ошибка валидации доказательств оставила 13 фрагментов незавершёнными. После закрытия и повторного открытия SQLite переиспользовано 49 партий / 565 фрагментов, 1 вызов партии повторён. Два параллельных повтора со стабильным ключом вернули один ID. Индекс повторно прочитал 13 фрагментов незавершённой партии. Границы готовых партий и проверенные фрагменты восстановлены из SQLite. Восстановленный запуск привязан к Work, публикует три артефакта, поле доставки из TXT вызвало конфликт и оставило полный итог пустым. Старый JSON проверяется отдельным сценарием Manager Work. Независимый `pdftotext` прочитал 576 страниц. RSS измерялся на Vitest worker, вместе с загрузкой тестового кода.
- Аварийный сценарий · отдельный HTTP-процесс остановлен `SIGKILL` после commit одной партии и до выдачи ответа. Клиент получил обрыв, при старте найден `INTERRUPTED_UNCERTAIN`. Два повтора получили 202 с одним ID. Из 12 партий переиспользована 1, заново отправлено 11, прочитан 131 из 144 фрагментов индекса. При замене PDF того же имени старый запуск завершился `INVALID_SOURCES`, 0 фрагментов зафиксировано, retry вернул 422. Уже опубликованный CSV побайтно совпал.
- Локальный стенд пользуется модельной фикстурой. Реальный провайдер и публикация в боевой среде не использовались.

## Воспроизведение

```bash
pnpm --filter @cosmora/api... --filter @cosmora/web... install --frozen-lockfile
pnpm --filter @cosmora/api^... build
pnpm --filter @cosmora/api build
pnpm --filter @cosmora/api typecheck
pnpm --filter @cosmora/web^... build
pnpm --filter @cosmora/web build
pnpm --filter @cosmora/web typecheck
KOSMORA_E2E_PRODUCTION=1 KOSMORA_E2E_CHROMIUM_EXECUTABLE=/tmp/chromium \
  pnpm --filter @cosmora/web exec playwright test -c playwright.acceptance.config.ts \
  e2e/supplier-office-handoff.spec.ts e2e/document-answer-retry.spec.ts --output /tmp/biz013-browser
KOSWORK_DOCUMENT_EVIDENCE_DIR=/tmp/biz013-large \
  pnpm --filter @cosmora/api exec vitest run test/document-answer-checkpoints.test.ts
pnpm --filter @cosmora/api exec vitest run test/document-answer-http.test.ts \
  test/document-answer-service.test.ts test/document-library-api.test.ts test/supplier-work-handoff.test.ts
pnpm --filter @cosmora/api exec vitest run test/manager-work.test.ts -t supplier
pnpm exec eslint $(git diff origin/pr-739 --name-only -- 'apps/api/**/*.ts' 'apps/web/src/**/*.tsx' 'packages/**/*.ts')
python3 docs/team/operation-2026-12-02/depth/deliveries/03/verify_document_work.py /tmp/biz013-large
python3 docs/team/operation-2026-12-02/depth/deliveries/03/verify_document_work.py \
  /tmp/biz013-browser/supplier-office-handoff-ex-c44b1--Work-and-an-invited-editor-chromium \
  --ocr-language apps/web/public/generated/ocr/lang/rus.traineddata.gz
git diff --check
node scripts/check-secrets.mjs
```

## Границы проверки

Большой пакет прошёл локальный API, реальную SQLite и исполнитель Work. Текст страниц отправлен в библиотеку из синтетической фикстуры и отдельно сверён с PDF через `pdftotext`. Живой браузерный путь с PDF.js и OCR пройден на двухстраничном скане, одна страница осталась без текста. Общее время и память браузерного OCR на 576 страницах не замерялись. Web build прошёл с предупреждениями об экспортах в существующих модулях вне Koswork. Уточнение контракта отправлено №1 и №2, их подтверждение к этому checkpoint не получено.
