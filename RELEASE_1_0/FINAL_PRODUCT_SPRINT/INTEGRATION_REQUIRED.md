# INTEGRATION_REQUIRED

Запросы к параллельному разработчику (ядро/интеграции/Koscode/Koswork/аккаунты/DevOps).
Каждый запрос: интерфейс, тест, причина, совместимость.

## Состояние после сведения с c7c904f4a

IR-01 реализован частично. При наличии style_evaluation проверка выполняется по сохранённому summary. Отдельный answer больше не может дать положительный результат для другого текста. Автоматическая приёмка отключена, результат остаётся pending для проверки старшим. Старые события без style_evaluation поддерживаются. Привязку произвольных требований из брифа к обязательным фактам пока не выполняем.

Проверки находятся в packages/core/test/stars-agent-skills.test.ts и apps/api/test/stars-style-http.test.ts. Описание ниже сохранено как исходная заявка.

## IR-01 — A02: bind accepted style/correction rules to mission result admission

**Problem.** `packages/core/src/stars-agent-skills.ts` exports `checkStarsStyle` and
`bindStarsSkills`, but no caller uses them when a Stars mission admits a `result`.
`AgentKnowledge.kind` includes `skill`/`style`/`correction`, and `agent_profile.communication`
is stored in `StarsOrganizationInput`, while `StarsMission` state has no agent profile field.
Therefore agent style parameters are persisted but do not affect result acceptance — A02
explicitly forbids such inert settings.

**Requested interface (owner of StarsMission contract):**

- add optional field to `StarsMission` result: `style_check?: { passed: boolean; not_checked: string[] }`
- add optional `communication?: AgentProfile["communication"]` to `MissionAgent` **only when the
  mission is created from an approved organization snapshot**, copied verbatim, never derived from
  text or from another agent's profile.
- `applyStarsMissionEvent` case `"result"` calls `checkStarsStyle` with `required_facts`/`forbidden`
  from the mission brief criteria and records the report in the result. A failed structural/style
  check must not silently mark the result `verified`; it keeps `verification: "pending"` with a
  machine-readable reason. It never asserts truth/intelligence/benchmark gain.

**Consumer:** Stars mission results UI + senior verification. **Compatibility:** all new fields
optional; old missions and results stay valid; no migration required.

**Test to add (by contract owner or me after approval):**

```
createStarsMission -> brief(criteria [...]) -> plan(agent with communication)
-> result(answer violating required_fact/format) -> style_check.passed === false
-> result(answer conforming) -> style_check.passed === true && verification still "pending"
```

**Why not in this PR:** changing `StarsMission` contract is owned by the parallel developer
(section 2 of assignment: "Не меняй чужие контракты незаметно. Подготовь точное описание...").

## Передача интегратору · #1093 · c7c904f4afef8f69c21ace7971241ee85b25a7db

- P2 / владелец Stars runtime и БД. React сообщает о повторном ключе part-… при совпадении строк состава. В packages/db/src/agent-team-run-store.ts:71–72 nodeIdFor берёт первые 16 hex SHA-256 от строки roster. Одинаковый вход даёт один ID. Проверить два экземпляра с одинаковой строкой, назначение менеджера и восстановление после reload. Согласовать стабильную идентичность экземпляров и совместимость сохранённых ссылок до правки. Контракт и БД здесь не менялись.
- P2 / владелец Work E2E. Наблюдение в shard 6, e2e/work-plan-reuse.spec.ts:210 (Work pins). Ранее прошёл после перезапуска, точечный локальный запуск успешен. При повторении сохранить trace первой ошибки и проверить состояние каталога после удаления навыка. Причина не установлена. Сохранить failOnFlakyTests.
- При сведении с integration/stars-browser-1093 отдельно сравнить источник текста для style_evaluation.answer с сохранённым результатом. Проверить расхождение входного текста и результата миссии. Прохождение тестов этой ветки не подтверждает поведение объединённой версии.
