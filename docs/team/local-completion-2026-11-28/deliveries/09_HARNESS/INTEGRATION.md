# INTEGRATION — 09_HARNESS

Ветка: `completion/memory-skills-files-20261128`.
База: main `132e609d7c6c47b13097437e3b56fe2bb5187ed7`.

## Integration commit (отдельно от feature)

`apps/api/src/app.ts` — единственное общее изменение волны, 8 строк:

```ts
if (dependencies.documentAnswerService)
  registerDocumentAnswerRoutes(
    app,
    dependencies.documentAnswerService,
    identityFor,
    // Harness 2: project-level file exclusions are enforced before extraction.
    (projectId, owner) =>
      dependencies.projectSourceStore?.excludedDocumentFileIds(projectId, owner) ?? []
  );
```

Никакие другие общие файлы (server.ts, exports, contracts barrel, lockfile)
в этой волне не менялись. Миграций нет: `project_source_exclusions` хранит
`source_kind` строкой, значение `document_file` не требует DDL.

## Feature-изменения (не общие файлы)

| Файл                                        | Изменение                                                                                    |
| ------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `packages/contracts/src/project-sources.ts` | additive `ExclusionSourceKindSchema` = UsedSource kinds + `document_file`                    |
| `packages/db/src/project-source-store.ts`   | `excludedDocumentFileIds()`; `isSharedExclusion()` для ролей; widened `isSharedSource` param |
| `packages/db/src/document-answer-store.ts`  | `DocumentAnswerError` code + `SOURCE_EXCLUDED`                                               |
| `apps/api/src/document-answer-service.ts`   | `ask(..., excludedFileIds)` — гейт до извлечения; фильтр в `library.search`                  |
| `apps/api/src/document-answer-routes.ts`    | параметр `excludedFileIds`, передача из app.ts; 409 для `SOURCE_EXCLUDED`                    |

## Конфликты/совместимость

- `document_file` — новое значение enum; существующие записи исключений
  (research_page/chat_message/project_message) читаются как раньше.
- Не-владельческие роли видят факт исключения файла без причины владельца
  (`isSharedExclusion`), причины остаются owner-only.
- `SOURCE_EXCLUDED` — новый код ошибки, маршруты маппят его в 409;
  клиенты, обрабатывающие только старые коды, увидят 409 как CONFLICT-класс.

## Реальные vs фикстурные зависимости

| Компонент                                                                                                                      | Статус                                            |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| `ContextMemoryStore`, `OwnerSkillStore`, `ChatSkillStore`, `DocumentLibraryStore`, `DocumentAnswerStore`, `ProjectSourceStore` | real (in-memory SQLite, настоящие миграции)       |
| `selectContextBundle`, `compactChatHistory`, `fitContextMemory`                                                                | real production path                              |
| `validateDocumentAnswer`, `packageBatches`, `saveBatch`, lineage replay                                                        | real                                              |
| Модель в C                                                                                                                     | deterministic mock transport (не сеть, не расход) |
| Live provider / HTTP wiring / semantic ranker / Drive upload                                                                   | not checked                                       |
