# Kosmora 1.0 — статус финальной консолидации

Срез: 16 декабря 2026 года. Этот документ фиксирует фактическое состояние GitHub и CI на дату проверки. Он не является разрешением на production deploy или публичный выпуск.

## 1. Единый кандидат

- PR: https://github.com/RLM-Company/Nexus-OS/pull/1079
- Ветка: `integration/kosmora-1.0-unified-review`
- Base: `main`
- Текущий HEAD: `0e3c91adc59bbfd7a019b8faf4263707f42759ac`
- Base SHA: `cafda1e63ada5bf2acc312aae53b6641b08a6928`
- Состояние PR: open, draft, mergeable.
- На предыдущем HEAD `bfb2766...` обязательные workflow завершились успешно. Для текущего HEAD `0e3c91a...` новый CI run `49883791395` создан и находится в очереди; release rehearsal, Windows desktop, Documents Office, P01–P08 и другие проверки запущены или ожидают runner. Старые PASS не переносятся автоматически на новый SHA.

### Исторические проверки PR #1079 на HEAD bfb276618ff72f3cdfcc8cc6a95b48e20b64bc94

| Проверка                                |         Run | Результат |
| --------------------------------------- | ----------: | --------- |
| CI                                      | 49628829516 | PASS      |
| API identity boundary                   | 49628829387 | PASS      |
| Dialogue communication checks           | 49628829474 | PASS      |
| Documents v2 Office acceptance          | 49628829470 | PASS      |
| P01–P08 prelaunch preparation           | 49628829422 | PASS      |
| Windows desktop                         | 49628829475 | PASS      |
| Release rehearsal evidence              | 49628829666 | PASS      |
| J performance baseline                  | 49628815911 | PASS      |
| Complete offline evidence validator     | 49628815478 | PASS      |
| M offline deployment inputs             | 49628815688 | PASS      |
| Staging recovery and incident rehearsal | 49628815433 | PASS      |
| Dialogue communication checks (push)    | 49628815483 | PASS      |
| K economics checks                      | 49628815616 | PASS      |
| Integrations v2 draft compiler          | 49628815507 | PASS      |
| Staging portable image delivery         | 49628815468 | PASS      |
| Staging integration inventory           | 49628815419 | PASS      |
| P01–P08 prelaunch (push)                | 49628815400 | PASS      |

Ссылки на Actions: https://github.com/RLM-Company/Nexus-OS/actions

## 2. Дополнительные stacked PR, ещё не включённые в единый кандидат

### PR #1080 — Stars agent duplication and lifecycle groundwork

- Ветка: `final/stars-studio-product`
- HEAD: `6004003298b66b2deedafe8cbba449ce34bbb3fa`
- Base: `integration/kosmora-1.0-unified-review`
- Состояние: open, draft, mergeable.
- Предыдущий HEAD `2500346...` получил `action_required` без jobs. После удаления временного self-mutating formatter workflow новый CI run `49883307391` запущен, но `Verify monorepo` завершился FAIL на Prettier только для `apps/web/e2e/organization-team-console.spec.ts`. Lint, typecheck, unit tests и build не запускались; Browser Acceptance shards ещё выполнялись на последней проверке.
- PR #1082 построен поверх этой ветки и содержит дополнительные проверки и hardening. Его успешный Browser Acceptance частично проверяет совокупное дерево, но не заменяет полноценную проверку PR #1080.

### PR #1081 — Core runtime, SSE usage, cancellation, admission and staging preflight

- Ветка: `final/core-runtime-release`
- HEAD: `5a4f0d409b48425512fe7d7485918809cbcb3a17`
- Base: `integration/kosmora-1.0-unified-review`
- Состояние: open, draft, mergeable.
- CI, API identity boundary, release rehearsal и Windows desktop завершились PASS. Push-проверки offline deployment, recovery, preflight, portable image, inventory, economics, performance и integrations завершились PASS.
- Известный P2: Windows Node 26.13.0 и 24.24.0 не укладываются в 5-секундный deadline сценария восстановления 576-страничного синтетического документа в `apps/api/test/document-answer-checkpoints.test.ts`; затем возникает EPERM при удалении fixture. Linux CI проходит. До закрытия нужно измерить фазы сценария и исправить владение fixture/очистку, не увеличивая deadline вслепую и не ослабляя assertions.
- Незакрыты независимое source/security review и повторная Windows acceptance после исправления.
- Evidence и точные workflow указаны в описании PR.

### PR #1082 — Stars A03–A05 hierarchy, mission graph and subagent admission hardening

- Ветка: `final/stars-a03-a05-hardening`
- HEAD: `4192fbe0c6e4ac5c4e721012b2ef8f5dd8e77e95`
- Base: `final/stars-studio-product` (PR #1080)
- Состояние: open, draft, mergeable.
- На предыдущем HEAD `6b0e3c9...` Browser Acceptance завершился PASS, но этот результат не переносится на новый SHA `4192fbe...`.
- Новый CI run `49883386403` завершился FAIL на `prettier --check .` до lint, typecheck, unit tests и build. Проверка форматирования сообщила о шести файлах, перечисленных ниже; Browser Acceptance и code-sandbox shards ещё выполнялись на последней проверке.
- Prettier сообщил о форматировании шести файлов:
  - `apps/web/e2e/organization-team-console.spec.ts`
  - `packages/core/src/stars-delegation.ts`
  - `packages/core/src/stars-mission.ts`
  - `packages/core/src/stars-organization-tasks.ts`
  - `packages/core/test/stars-a03-a05-guards.test.ts`
  - `packages/core/test/stars-mission.test.ts`
- Исправить форматирование штатной версией Prettier из lockfile, затем запустить полный `pnpm check:core`, Browser Acceptance и повторить все обязательные проверки на новом SHA. Не исключать файлы из Prettier и не отключать gate.

## 3. Текущая карта зависимостей

```text
main
└── PR #1079 — единый кандидат K15 + Communication + Design XXVIII
    ├── PR #1080 — Stars agent duplication/lifecycle
    │   └── PR #1082 — Stars A03–A05 hardening
    └── PR #1081 — core runtime and staging preflight
```

Предлагаемый порядок консолидации после исправлений и проверки:

1. Закрыть formatting и полный CI PR #1082.
2. Подтвердить проверки PR #1080 на актуальной вершине; разобраться с `action_required` через штатные разрешения GitHub, не обходить защиту.
3. Объединить #1082 в #1080, затем проверить и объединить #1080 в #1079.
4. Закрыть P2 Windows issue и независимый review PR #1081; затем объединить #1081 в #1079.
5. На обновлённой вершине #1079 повторить полный набор обязательных workflow и release evidence.
6. Только после этого снять Draft, выполнить независимую приёмку и объединить единый PR в main при соблюдении branch protection.

Не выполнять merge по устаревшему SHA. После каждого merge зафиксировать новый HEAD и повторить проверки, которые могли измениться.

## 4. Подготовка к дизайну

В PR #1079 уже присутствует папка `design-handoff/` со следующими документами:

- `DESIGN_SYSTEM.md`
- `COMPONENT_INVENTORY.md`
- `SCREEN_INVENTORY.md`
- `INTERACTION_SPEC.md`
- `DESIGN_DEBT.md`
- `DESIGN_INTEGRATION_GUIDE.md`
- `DESIGN_ACCEPTANCE.md`

Следовательно, не создавать вторую параллельную документацию. Сначала актуализировать существующие документы после консолидации и сверить маршруты/компоненты с финальным кодом. Отдельно провести визуальную приёмку на desktop и mobile с реальными скриншотами и интерактивными сценариями. Визуальный дизайн-проход остаётся следующим отдельным этапом; текущий handoff не означает, что финальный дизайн уже интегрирован.

## 5. Запреты и критерии

- Не выполнять production deploy, promotion, миграцию пользовательских данных или реальные платные вызовы в рамках этого этапа.
- Staging deploy разрешён только в пределах действующего runbook и ранее согласованных полномочий.
- Не считать `SKIPPED`, `NOT RUN` или `action_required` успешным результатом.
- Не удалять ветки и исторические PR до подтверждения, что изменения включены в итоговую историю.
- Не обходить branch protection, approvals или required checks.
- Не менять продуктовые требования, тарифы и security boundaries ради зелёного CI.
- Серверный drop и развёртывание выполняет Codex по отдельному runbook после передачи точного финального SHA и артефактов.

**Статус на момент среза:** PR #1079 имеет новый HEAD с CI в очереди; дополнительные изменения Stars и Core Runtime не консолидированы. PR #1080 и #1082 заблокированы Prettier gate, PR #1081 имеет открытый Windows P2 и требует независимого review. Временный self-mutating formatter workflow удалён из обеих Stars-веток. Полное завершение релизной консолидации не подтверждено.
