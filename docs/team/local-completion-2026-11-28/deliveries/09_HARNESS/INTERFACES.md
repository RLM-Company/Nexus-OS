# INTERFACES — 09_HARNESS (память → Skills → большие файлы)

База: main `132e609d7c6c47b13097437e3b56fe2bb5187ed7` (включает слитый PR #692
предыдущей волны: scope-aware selection в chat path, 12 BIZ-сценариев,
Drive manifest bridge). Ветка: `completion/memory-skills-files-20261128`.

## A — долговременная работа (существующие интерфейсы, которые держат приёмку)

- `ContextMemoryStore` (`packages/db/src/context-memory-store.ts`):
  `create/update/forget/forgetScope/versions/list/resolve/resolveAsync/localSnapshot`.
  Владелец-фильтрация в каждом методе (`owner_id` в SQL); `forget` удаляет
  запись и все версии (FK cascade), исходные сообщения остаются;
  `forgetScope` возвращает счётчики удалённых versions/index chunks.
- Сжатие истории: `compactChatHistory` (`packages/core/src/chat.ts`) —
  extractive цитаты с source refs, не LLM-саммари.
- Отбор в реальном пути: `selectContextBundle()` вызывается в
  `apps/api/src/general-chat-routes.ts` и
  `general-chat-background-run-coordinator.ts` перед `buildRequest()`;
  применяет owner scope, актуальную ревизию, удаление и отсев несовпадающих.
- Проектный контекст: `projectChatContext` подставляет выдержки других чатов
  проекта в user-сообщение с `[scope]`-источником, никогда как system rule.
- Исключения источников: `ProjectSourceStore.excludedSourceIds()` передаются в
  recall path (`app.ts` → `registerContextMemoryRoutes`).

## B — Skills (существующие интерфейсы)

- `OwnerSkillStore` (`packages/db/src/owner-skill-store.ts`): `create` с
  idempotent `client_request_id`, `update` с `expected_version` (до 20 версий),
  `restore` к прошлой версии, версии в `owner_skill_versions`.
- `ChatSkillStore.skills.forRun(runId, owner)` — snapshot выбора навыка для
  каждого run; приоритет `task > chat > project > owner`
  (`CHAT_SKILL_PRECEDENCE`), конфликт одинакового `skill_id` на разных scope
  разрешается детерминированно с пометкой suppressed.
- Компилятор специализаций: `compileSpecialization(input)` → inert
  `kosmora.specialization-draft.v1` (`accepted: false`), endpoint
  `POST /api/v1/owner-skills/specializations/compile`.
- Проверка результата: `evaluateSkillResult` — формат/обязательные факты/
  запреты; честный `not_checked: [truth, intelligence, benchmark_gain]`.

## C — большие файлы (существующие интерфейсы)

- Library pipeline: `POST /document-library` (stage, ≤20 MB) →
  `PUT /:fileId/index` (страницы → `chunkLibraryPages`, page/line refs) →
  ready; `POST /:fileId/failed|retry|cancel`.
- `DocumentAnswerService.ask(projectId, ownerId, question, fileIds, mode,
excludedFileIds?)` — НОВЫЙ параметр: исключённые файлы отклоняются ДО
  извлечения (`SOURCE_EXCLUDED`, 409); `library.search` тоже фильтрует.
- Deep run: coverage (`total/analyzed/failed chunks`, per-file pages),
  партии `packageBatches`, `ANALYSIS_WORKERS = 3`, durable
  `saveBatch(input_hash)`, retry с lineage replay по `input_hash` — hash
  включает content источников, поэтому изменённый файл не переиспользует
  старый checkpoint.
- Независимая проверка выводов: `validateDocumentAnswer` — дословная цитата
  обязана входить в точный чанк (`normalize(...).includes`), иначе строка
  помечается «интерпретация модели» или отклоняется
  (`INVALID_CITATION/UNVERIFIED_QUOTE/NO_VERIFIED_QUOTATIONS`).

## Что добавляется в этой волне

1. `ProjectSourceStore.excludedDocumentFileIds(projectId, owner)` — id
   исключённых файлов проекта (source_kind `document_file`), плюс additive
   `ExclusionSourceKindSchema` в контракте.
2. Гейт исключений в `ask()` до извлечения + фильтр в `library.search` +
   проводка в маршруты из `app.ts` (integration commit).
3. Приёмочные скрипты (локальный harness) для A/B/C с журналами.

## Принадлежность и границы

- Не создаю новый store: всё на `ContextMemoryStore`, `OwnerSkillStore`,
  `DocumentLibraryStore`, `DocumentAnswerStore`, `ProjectSourceStore`.
- Drive OAuth/transport — OC2; здесь только consumption существующего
  интерфейса (манифест прошлой волны).
- Agent hierarchy/scheduler/membership — Harness 1/3, не трогаю.
- Миграций не добавляю: `project_source_exclusions` хранит строки
  source_kind, новое значение не требует DDL.
