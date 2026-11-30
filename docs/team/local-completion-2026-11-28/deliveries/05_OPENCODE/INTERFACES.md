# INTERFACES — Koscode completion 2026-11-28 (05_OPENCODE)

База: `132e609d7c6c47b13097437e3b56fe2bb5187ed7` (main, включает #704 отдельную навигацию).
Ветка: `completion/koscode-20261128`. Зона: code-agent service/executor/workspace,
patch/editor, проверки, GitHub-путь Koscode. Обычный чат и старая оболочка не трогаются.

## Полная петля (проверена по коду и тестам, не переписана)

1. **Repository/revision**: `GithubIntegration.status/tree` → замороженные
   `base_sha` (commit SHA) + `tree_sha` + `workspace_scope` (HMAC binding);
   рекурсивное дерево с восстановлением усечённых ответов; чтение файлов по
   blob SHA (≤40 файлов, ≤500 КБ), credential-guard до durable записи.
2. **Context**: детерминированный выбор путей (`selectCodeContextPaths`),
   ограниченное дерево (`selectCodeTreePaths`, ≤128 путей/12 КБ), нумерация
   строк только для промпта; `snapshot_digest` фиксирует снимок.
3. **Model proposal**: один стрим `manager_work_draft`, tool-режим
   (`propose_patch`) или строгий JSON-fallback, ≤6 ходов, output checkpoint,
   резерв бюджета до dispatch; автоматические повторы запрещены
   (`MODEL_RETRY_REQUIRES_CONFIRMATION`).
4. **Checked diff**: `applyCodeAgentUnifiedDiff` — точное применение без fuzz,
   привязка base SHA + digest снимка + blob index до/после, уникальный
   preimage (KMP), квоты до поиска. Атомарно: повреждённый multi-file патч не
   применяется частично (новый тест).
5. **Execution/acceptance**: изолированный OCI/HTTP-sidecar исполнитель,
   без сети, non-root, read-only, pinned image; PASS требует exit 0 +
   `cleanupVerified` + совпадение digest. Ошибка возвращается модели только
   через явный owner-approved `repair-v2` (один платный ход, feedback как
   untrusted данные).
6. **Draft PR**: CAS `publishing` → `drafts.claim` → re-check base SHA
   (`GITHUB_BASE_CHANGED` до записи) → tree/commit/branch/PR с checkpoint
   `published_sha` → валидация ответа; потерянный ответ → `uncertain` +
   read-only `reconcile`; идемпотентный повтор publish отклоняется (409).

## Новое в этом срезе

- `POST /api/v1/projects/:id/code-agent/:runId/reopen` — явное повторное
  открытие отменённой/прерванной задачи внутри того же durable run:
  - с сохранённым proposal → назад в `proposed` для повторного
    редактирования/согласия (бесплатно, без второго запроса модели);
  - без proposal → новый bounded запуск подготовки после свежего чтения
    дерева; снимок прерванной попытки сбрасывается.
  - Ограничения: `REOPEN_DRAFT_EXISTS` (не форкает второй путь публикации),
    `RECONCILIATION_REQUIRED` для publishing/uncertain/published,
    `REOPEN_LIMIT` (максимум 3 перезапуска подготовки), `WORKSPACE_BUSY`.
  - Журнал и артефакты остаются привязаны к той же задаче; `reopen_count`
    входит в новый `CodeAgentRun`.
- Ключ идемпотентности guarded-операций теперь включает номер попытки:
  `code-agent:<runId>:<reopen_count>:<action>` — reopen не получает
  `RECOVERY_REQUIRED` и не отдаёт устаревший replay отменённой попытки.
- UI (`code-agent/page.tsx`): кнопки «Открыть задачу для правок» /
  «Повторить запуск подготовки» на отменённых/провальных задачах без draft;
  тексты ошибок REOPEN_*, WORKSPACE_BUSY.
- Live-приёмка `code-agent-live-github.acceptance.ts` параметризована
  владельцем: `COSCODE_LIVE_GITHUB_APPROVE=<repo>:<branch>`,
  опциональный `COSCODE_LIVE_GITHUB_BASE_SHA`, layout тестового репозитория
  (README.md + src/add.mjs + src/add.test.mjs) проверяется перед работой;
  удалён захардкоженный SHA умершей ветки.

## Зависимости (не переписываются)

- native/desktop — OC3; GitHub OAuth/transport — OC2 (статический bearer
  transport уже работает, OAuth — их зона); developer API — Codex.
- Общие registration/contract изменения не выполнялись; app.ts не менялся.
