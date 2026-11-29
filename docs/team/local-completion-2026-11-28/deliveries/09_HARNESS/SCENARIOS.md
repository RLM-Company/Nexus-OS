# SCENARIOS — 09_HARNESS (память → Skills → большие файлы)

Ветка `completion/memory-skills-files-20261128`, база main
`132e609d7c6c47b13097437e3b56fe2bb5187ed7`. Документ описывает приёмочные
сценарии и что именно они проверяют. Журнал: `harness09-journal.json`.

## A — долговременная работа (приёмка памяти)

| #   | Сценарий                       | Проверка                                                                     |
| --- | ------------------------------ | ---------------------------------------------------------------------------- |
| A1  | Два владельца в одной БД       | resolve owner-B не возвращает записи owner-A                                 |
| A2  | Решение v1 → v2 (тот же title) | resolve возвращает v2; обе версии в `versions()`; старая не перетирает новую |
| A3  | Constraint в tight budget      | `fitContextMemory` сохраняет обязательное ограничение                        |
| A4  | Сжатие длинной истории         | `compactChatHistory` — точные цитаты с provenance                            |
| A5  | Исправление факта              | update с `expected_version` CAS; STALE_MEMORY при гонке                      |
| A6  | Удаление                       | `forget` удаляет запись+версии+index chunks; исходные сообщения остаются     |
| A7  | Исключение источника           | excluded chat_message не возвращается recall'ом                              |
| A8  | Scope-изоляция                 | чатная запись не видна проектному target и наоборот                          |
| A9  | Restart                        | `localSnapshot` JSON round-trip                                              |

## B — Skills (приёмка)

| #   | Сценарий                    | Проверка                                                                     |
| --- | --------------------------- | ---------------------------------------------------------------------------- |
| B1  | Компиляция специализации    | inert draft, `accepted: false`, не выдаёт прав                               |
| B2  | Принятие                    | `OwnerSkillStore.create` идемпотентно по request id → версия 1               |
| B3  | Применение на новом задании | включённый навык меняет результат по явному критерию (`evaluateSkillResult`) |
| B4  | Полезная правка             | correction → версия 2                                                        |
| B5  | Rollback                    | restore к v1 возвращает прежнюю оценку                                       |
| B6  | Отключение                  | результат иной, но корректный; старая версия читаема                         |
| B7  | Конфликт инструкций         | приоритет task > chat > project > owner, suppressed видны                    |

## C — большие файлы (приёмка)

| #   | Сценарий                      | Проверка                                                                     |
| --- | ----------------------------- | ---------------------------------------------------------------------------- |
| C1  | Контрольные факты в страницах | «Контрольный факт Q1=200», «Q2=150» с номерами страниц                       |
| C2  | Deep run с mock-моделью       | `validateDocumentAnswer` требует дословную цитату из точного чанка           |
| C3  | Отмена                        | cancel → durable status; uncertain cost hold сохраняется                     |
| C4  | Продолжение (retry)           | verified партии переиспользуются по `input_hash` → `reused_chunks > 0`       |
| C5  | Отчёт покрытия                | `total/analyzed/failed chunks` + `analyzed_pages` per file                   |
| C6  | Устаревший checkpoint         | файл переиндексирован с новым содержимым → `reused_chunks == 0` в новом run  |
| C7  | Исключение файла              | `document_file` exclusion → `ask` бросает `SOURCE_EXCLUDED` ДО вызова модели |
| C8  | Два владельца                 | owner-B не может ask с file_ids owner-A (`INVALID_SOURCES`)                  |

## Состав команды проверки

- Модель: deterministic mock transport (никаких сетевых/платных вызовов).
- Реальные модули: `ContextMemoryStore`, `OwnerSkillStore`, `ChatSkillStore`,
  `DocumentLibraryStore`, `DocumentAnswerService/Store`, `ProjectSourceStore`,
  `compactChatHistory`, `selectContextBundle`, `fitContextMemory`,
  `compileSpecialization`, `evaluateSkillResult` — production-код, не копии.
- Честные границы: truth/модельное качество/live provider/real HTTP wiring/
  semantic ranker/Drive upload — not checked, перечислены в журнале.

## Качество первой группы и расширение каталога

BIZ-013 (сравнение поставщиков) и BIZ-040 (реестр полей) из прошлой поставки
переиспользуются как проверенные процедуры; новые сценарии этой волны
расширяют каталог только после прохождения приёмки A/B/C — не ради числа названий.
