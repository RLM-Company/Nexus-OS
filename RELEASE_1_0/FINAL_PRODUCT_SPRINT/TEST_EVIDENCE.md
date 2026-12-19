# TEST_EVIDENCE

Формат: SHA · команда · результат · уровень (local-unit/integration-fixture/real-tool/live-provider/owner-device).

## Старт — база 62f288ca (PR #1092 head), local-unit

```
packages/core: vitest run (14 Stars files)                 84 passed / 84
apps/api: vitest run --testTimeout=30000 (38 Stars files)  103 passed / 103
```

## A04 — масштаб карты 100 агентов (e2e fixture)

```
apps/web e2e/stars-map-scale.spec.ts (chromium)  1 passed (49.3s incl. WebServer startup)
```

Синтетическая организация: 10 отделов, 100 агентов, 1 chief + 9 manager (валидная иерархия
по organizationAssignments),真实的 org API + карта. Проверено: страница открывается,
все 100 планет рендерятся и доступны `[data-planet]`, выбор агента 99 работает,
время рендера < 30с. Модели/платные запросы/устройства — не использовались.
Уровень: integration-fixture (real browser + fixture API).

Без `--testTimeout=30000` 8 тестов падают по таймауту 5000ms на Windows из-за
медленного `runMigrations(:memory:)`; это инфраструктурный таймаут, не продуктовый failure.
CI на Linux использует стандартный timeout и проходил на предыдущих SHA. Уровень: local-unit /
integration-fixture. Live/provider/device — не запускалось (по I_ACCEPTANCE заблокировано).

## A04 paging + A01 description draft (local-unit)

```
apps/web src/app/stars/stars-map-paging.test.ts     9 passed / 9
packages/core test/stars-agent-description.test.ts  4 passed / 4
```

A04: 5/20/50/100 agent ranges addressable, no partial page past last agent.
A01: deterministic model-free draft from free text; unknown text yields generic executor
with owner-supplied autonomy ceiling; raw text is marked untrusted in instructions;
no secret/identity promoted into name/role; unsafe id rejected.

## Final Stars regression � head d45c58f4 (local-unit, Windows)

```
packages/core: 17 Stars test files, 93/93 passed
apps/api:      40 Stars test files, 105/105 passed (--testTimeout=30000)
```

Includes A02 style binding, A11 synthetic five-agent team, A09 wake condition,
A04 paging/scale, A10 handoff, K6 reconnect. No live/provider/device calls.
