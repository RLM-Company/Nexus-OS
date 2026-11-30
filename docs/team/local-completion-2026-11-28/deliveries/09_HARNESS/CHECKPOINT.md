# CHECKPOINT — 09_HARNESS

Ветка: `verify/719-707-collab` (изолированный worktree `verify-719-707`).
База: main `132e609d7c6c47b13097437e3b56fe2bb5187ed7`.
HEAD: `db4921b1` = `origin/pr-719-head` (`195d3203`) + мерж `origin/pr-707-head`
(`6e49040d`, research: уточнение вопроса, проверяемые источники и быстрый поиск).
Совместная работа #719 и #707 проверена без конфликтов слияния.

## Состояние по направлениям

### A — долговременная память: ГОТОВО

- Реальный production-путь: `selectContextBundle()` вызывается в прямом и
  фоновом chat request path (из волны 2026-11-27, слито в main).
- Приёмка (16 assertion'ов): исправление факта (update CAS, версия 2),
  конфликт версий (v2 выигрывает, v1 остаётся в истории как датированная),
  удаление (forget удаляет запись + версии + index chunks), scope-изоляция
  (личная/чатовая/проектная не смешиваются), исключение источника до recall,
  чужой владелец получает пустой результат, сжатие длинной истории с точными
  цитатами и provenance, restart через JSON round-trip.

### B — Skills: ГОТОВО

- Приёмка (7 assertion'ов): компиляция специализации → инертный draft →
  принятие (версия 1) → применение на новом входе по явным критериям →
  правка (версия 2) → rollback (версия 3 с содержимым v1) → отключение
  (иной корректный результат) → старые версии доступны.
- Инструмент настройки специализации: `POST /api/v1/owner-skills/specializations/compile`
  (инертно, ничего не сохраняет) + существующие версионирование/rollback на
  `OwnerSkillStore` (владельческий store, не новый движок).

### C — большие файлы: ГОТОВО

- Приёмка (17 assertion'ов): контрольные факты в страницах, deep run с
  mock-моделью и валидацией дословных цитат, отмена (durable cancelled),
  продолжение через retry с lineage replay (`reused_chunks > 0`), полный
  отчёт покрытия (`analyzed_chunks + failed_chunks === total_chunks`),
  изменённый файл → новый run с `reused_chunks === 0` (старый checkpoint
  не применяется), исключение файла до извлечения (`SOURCE_EXCLUDED`, 409),
  два владельца (NOT_FOUND для чужого файла).

### Совместная работа #719 + #707: ГОТОВО

- Мерж `pr-707-head` в `pr-719-head` прошёл без конфликтов (26 файлов,
  670+/102- строк, research coordinator, web-search, research-synthesis,
  research-store, e2e-фикстуры, research-canvas spec).
- Typecheck: contracts, core, db, api — 0.
- Lint (eslint) по изменённым файлам — 0.
- Prettier check — 0.
- Приёмка `harness09-acceptance.mjs` — **40/40 assertion, exit 0**:
  - исключённый источник не попадает в модель (`SOURCE_EXCLUDED` до извлечения,
    `модель вызывалась только для разрешённых файлов`);
  - цитаты открываются (источник объясним (M:id), source hash (provenance),
    адресная ссылка на чанк, точная цитата в решении);
  - противоречия сохраняются (`constraint сохраняется и обязателен`,
    `constraint выживает в tight budget`);
  - отмена и восстановление (`отмена фиксируется durably`,
    `retry доведён до done`, `старый checkpoint не применяется к изменённому
    содержимому`);
  - живой поиск: `deep run завершён`, `coverage complete`,
    `все чанки проанализированы`, `run1 status: done error: null`, 4 model calls.

## Осталось

- Честные границы перечислены в `harness09-journal.json` (`not_checked`):
  truth модельных выводов сверх дословной цитаты, живой провайдер, реальный
  HTTP-wiring, semantic ranker/embeddings, Drive upload (OC2).
- OCR/сканы: реестр BIZ-040 помечает сомнительные символы; живой OCR-прогон
  не выполнялся.
- Живой поиск после настройки поискового сервиса: пока deep-run приёмка
  пройдена с mock-моделью; настройка живого поискового сервиса и прогон
  против реального провайдера — отдельная задача, не заявлена в этой волне.
- Регистрация в общем реестре миграций не требуется — новых миграций нет.

## Воспроизводимый прогон

```
node --preserve-symlinks --preserve-symlinks-main --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
  scripts/harness09-acceptance.mjs
→ 09_HARNESS ACCEPTANCE PASS — 40 assertions, exit 0
```
Требует предварительно собранных `packages/*/dist` (turbo build) и
`apps/api/dist` (запускаются из dist; `--experimental-strip-types` не
разбирает TS parameter properties в исходниках).
Журнал: `harness09-journal.json`.
