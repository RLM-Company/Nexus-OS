# Request 07 — role change + responsible-verified conflict resolution

Кому: №1 (владелец общих Stars-контрактов/миграций/маршрутов).
От: 07 (collaboration, Stars).

Требуемое поведение для петли «два аккаунта → конфликт/изменение роли → отзыв»:

1. **Role change на живом участнике**: `viewer ↔ editor` без удаления и повторного приглашения.
   - `PATCH /api/v1/projects/:projectId/members/:accountId` с `{ expected_version, role }`.
   - Роль меняет только owner проекта; `role: "owner"` недоступен (единственный owner — владелец проекта).
   - Изменение роли должно аннулировать уже принятые editor-права: `accepted_at` сбрасывается при повышении viewer→editor (требуется повторное принятие), а при понижении editor→viewer немедленно перестают действовать `editingAccount` и `starsInputsAllowed`.
   - CAS по версии участника (409 при устаревшей), auditor event в журнале проекта.

2. **Conflikt/разрешение с проверкой ответственного**:
   - Новые маршруты `POST /api/v1/stars/missions/:id/conflicts` (создать конфликт из двух несовместимых указаний) и `POST .../conflicts/:id/resolve` (решение).
   - Тело НЕ принимает `owner`/`from`/`role` как доказательство: личность берётся из `identityFor(req)`.
   - `resolve` разрешён только аккаунту `brief.responsible` (или owner проекта), с cattle `expected_version`.
   - Конфликт/разрешение должны работать и при привязанном WorkDAG (сейчас `STARS_USE_WORK_PLAN` блокирует все `/events`) — через отдельные маршруты, не меняющие DAG.
   - Идемпотентность по `client_request_id`; повтор возвращает тот же результат.

Совместимость: существующие `revoke/leave/invite/accept` и Stars events не ломаются. Мои модули живут в изолированных leaf-файлах; общие файлы (`project-members.ts`, `project-membership-store.ts`, `stars-mission-routes.ts`, `app.ts`) предлагается изменить минимально или передать мне точечный integration commit.

Потребитель: UI/API 07, интеграционный тест с двумя аккаунтами.
