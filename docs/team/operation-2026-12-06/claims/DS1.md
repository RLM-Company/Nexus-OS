# DS1 — карта цепочки знаний (на `* main 90adb284`)

Источник: read-only инвентаризация 4 подсистем + COMMON_RU.md. Это карта,
а не отчёт о выполнении; тесты ниже — существующие в репозитории, не свежий прогон.

## Цепочка данных и production-код

| Этап                            | Реальный код                                                                                                                                                                      | Что уже работает                                                                                                                              |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Байты: staged upload, ZIP→члены | `apps/api/src/document-library-routes.ts`, `packages/db/src/document-library-store.ts`, `apps/web/src/app/library-upload-queue.ts`, `bounded-zip.ts`, `library-archive-import.ts` | 20 MB/100 файлов квоты, ZIP64/bomb/symlink/CRC-защита, один уровень вложенности, отложенный inflate, честный `skipped`, lost-POST→`uncertain` |
| Верифицированная экстракция     | `packages/core/src/document-library.ts`, `library-scan-ocr.ts`, `studio-files-library-client.ts`, `document-source-proof.ts`                                                      | Чанки со страницей/строкой, OCR растровых PDF с watch dog, 410 `SOURCE_CHANGED` по хэшу фрагмента                                             |
| Источники и границы             | `apps/api/src/document-answer-service.ts`, `project-source-store.ts`, `web-search.ts`, `research/page-reader.ts`, `research-coordinator.ts`                                       | Exclusion gate до и во время извлечения, owner-scope, SSRF-safe reader, каноникализация/дедуп                                                 |
| Ответ/исследование              | `document-answer-service.ts`, `research-synthesis.ts`, `packages/core/src/research/index.ts`                                                                                      | Строгая проверка `«verbatim» [Sn]`, deep-батчи с линеажем, fail-closed `INCOMPLETE_COVERAGE`, сравнение/противоречия, бюджет                  |
| Сохранённое знание              | `packages/db/src/document-answer-store.ts`, `apps/api/src/research/research-store.ts`, `context-memory-store.ts`, `project-memory-store.ts`, `semantic-index-store.ts`            | Идемпотентность, lineage, чекпоинты, crash-recovery без автодиспатча, версии/forget/expiry памяти                                             |
| Позднее использование           | `context-memory-store.ts`, `general-chat-routes.ts`, `packages/core/src/context-memory.ts`, `context-evidence-selection.ts`, `chat.ts`                                            | Recall owner-scope, приоритет новых ревизий, точные цитаты, упаковка в реальный остаток бюджета                                               |

## Где теряются страницы / вложенные файлы / ссылки / версии / разрешения

1. **Версии сохранённых ответов:** search-ответ не хранит version/sha; GET `/answers` и `/answers/:id`
   отдают старый текст после re-upload без пометки. (gap #1)
2. **Отзыв источника:** исключённый файл остаётся в `list`; research применяет exclusion
   только к проекции синтеза, оставляя пустой `S3` в реестре; receipts продолжают отдавать
   байты. (gap #1)
3. **Архивный lineage:** разворачивается один уровень; deeper/broken → `skipped` только счётчиком
   без имён; breadcrumb `›` вместо реального пути; родительский архив не сохраняется. (gap #3)
4. **Пустые страницы:** `flush()` пропускает пустой chunk; OCR-неудачная страница живёт только
   в `unindexed_page_ranges`. (gap #4)
5. **Частичный deep:** `INCOMPLETE_COVERAGE` fail-closed без частичного отчёта; retry после
   re-upload拒绝 `INVALID_SOURCES`. (gap #2)
6. **Research silent drops:** `deduplicateCandidates()` молча отбрасывает кривые URL, дубли и
   всё после 5-го; `WebSearch` гасит ошибки `catch {}`; `verifyResearchClaim()` не вызывается
   из основного пути. (gap #6)
7. **Память:** `source:null` никогда не переходит в `changed/unavailable`; `forget` сохраняет
   канонические сообщения (это правильно), но receipts остаются доступны после exclude. (gap #1)

## Что НЕ переделывать (уже реализовано и покрыто тестами)

- Upload/index/search/download/delete, 3000-страничная цитата: `apps/api/test/document-library-api.test.ts:28–108`
- ZIP/ZIP64/бомбы/CRC/один уровень/честный skipped: `apps/web/src/app/library-archive-import.test.ts:14–148`
- Очередь загрузки continuation/cancel/lost POST/uncertain: `apps/web/src/app/library-upload-queue.test.ts:35–119`
- OCR растрового PDF: `apps/web/e2e/document-library.spec.ts:119–197`
- Чанкинг/ранжирование/цитата: `packages/core/test/document-library.test.ts:5–28`
- Coverage + отчёт: `apps/api/test/document-answer-http.test.ts:180–196`, `apps/web/src/app/studio-files-report.test.ts:44–116`
- Retry/идемпотентность/линеаж/chekpoints/pause/SIGKILL/fragment 410: `apps/api/test/document-answer-checkpoints.test.ts:341–748`
- Exclusion gate: `apps/api/test/document-answer-http.test.ts:333–362`
- Research поиск→чтение→отчёт→сохранение/mirror/contradiction/cancel/resume/бюджет: `apps/api/test/research-workflow.test.ts:145–408`, `packages/core/test/research-*.test.ts`
- Память provenance/версии/forget/expiry/dedup/семантика/компакция: `packages/db/test/context-memory.test.ts:201–464`, `packages/db/test/memory-*.test.ts`, `packages/core/test/context-evidence-selection.test.ts:83–158`, `apps/web/e2e/context-memory.spec.ts:7–307`

## Матрица приёмки (пользовательские сценарии)

| ID  | Сценарий                                                                                                   | Статус    |
| --- | ---------------------------------------------------------------------------------------------------------- | --------- |
| S1  | Многостраничный документ: цитата страницы, coverage, ответ после правки файла помечает источник устаревшим | в работе  |
| S2  | Архив с несколькими файлами + явный пропуск с именами                                                      | следующий |
| S3  | Повтор после сбоя: INCOMPLETE_COVERAGE + частичный отчёт                                                   | следующий |
| S4  | Исправление сохранённого факта: новая версия побеждает, старая не выдаётся за текущую                      | следующий |
| S5  | Отзыв источника + два владельца: excluded/revoked не читается чужими                                       | следующий |

## Решение первого среза

Единая модель происхождения и валидности сохранённого ответа:
`AnswerSource` + version/sha; `store.validity()`; GET-роуты с `stale/sources_changed`;
не трогать planner, автоизвлечение, бюджет, оболочку чата.
