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
