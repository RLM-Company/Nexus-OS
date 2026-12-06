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
`AnswerSource` + version/sha; `store.validity()`; GET-роуты с `validity`;
UI честно помечает устаревший ответ как историю; не трогать planner,
автоизвлечение, бюджет, оболочку чата.

## Сделанные срезы (12.12)

1. `fe5f5f80` / `5eeb60ad` — валидность сохранённых ответов:
   `AnswerSource.file_version/file_sha256`, `DocumentAnswerStore.validity()`,
   GET `/answers` и `/answers/:id` отдают `validity`. 5 новых тестов
   (`packages/db/test/document-answer-validity.test.ts`): valid / changed /
   deleted / excluded / owner-isolated.
2. `446dbb1c` — именованные пропуски архивов: `skipped_members` с breadcrumb
   и причиной, UI показывает каждый пропуск. Новый тест в
   `library-archive-import.test.ts`; 14 архивных/очередных тестов проходят.
3. `03902ad6` — UI показывает stale-ответ как историю с категориями
   changed/deleted/excluded. `AnswerReport.validity`, тест отчёта 4/4.

Проверки среза: eslint/prettier/zero tsc (db/api/web), vitest:
`document-answer-http + service + validity` 10/10,
`library-archive-import + queue` 14/14, `studio-files-report` 4/4.

## Оставшиеся реальные пункты (не закрыты в этой петле)

- S3 частичный отчёт: `INCOMPLETE_COVERAGE` остаётся fail-closed; частичный
  coverage уже сохраняется и показан в UI (`document-answer-http.test.ts:180–196`).
  Отдельного backend-теста на настоящий разрыв нет — добавлен был хрупкий мок
  и удалён; ответственность: владелец решения об изменении fail-closed политики.
- S4/S5 память и отзыв: `source_chat_ids`, `forget`, `changed/unavailable`,
  excludeMessageIds уже реализованы и покрыты `memory-*.test.ts`; новый срез
  не менял эти пути.
- S6/S7 дедупликация/приоритет/кросс-чат: уже в `context-evidence-selection.ts`,
  `project-chat-context.ts`, покрыты `context-evidence-selection.test.ts` и
  `context-memory.spec.ts`.
- Research planner/`verifyResearchClaim` не вызван из основного пути — крупный
  отдельный срез, не закрыт; требуется отдельная петля.
- Живая приёмка (настоящие ключи/провайдер/пользователь) не проводилась.
