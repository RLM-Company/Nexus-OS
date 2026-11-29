# OC4 Desktop — DELIVERY

## Срезы ветки completion/desktop-browser-20261128

| Срез | SHA                                        | Содержание                                                                                                                                                                           |
| ---- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | `ef53dc384902bbcc74f77be85691288ff6e646a9` | executor-bridge: typed мост executor-target ↔ живой runtime; авторизация действий в ComputerSession (fail-closed); packaged стадии office-cycle и lease-handover; packaging          |
| docs | `d57dd39ccd1db445b3499d7e5558fdc7d2d999c1` | INTERFACES/SCENARIOS/CHECKPOINT                                                                                                                                                      |
| 2    | `b9e84ebf8f692e90b045cbe25c70c8cae812dc50` | typed recovery events: закрытое окно → window_changed (retryable), focus/pointer отказы → focus_unavailable/pointer_unavailable; INPUT_REJECTED остаётся fail-closed (тест-контракт) |

**Base:** `132e609d7c6c47b13097437e3b56fe2bb5187ed7` · **PR:** #709

## Реальные возможности

- Stars/Voice/Games hosts получают typed descriptor действующего runtime
  (`createExecutorBridge().target()`, `checkpoint()`), совместимый с
  `executor-target.cjs`; их бизнес-логика не дублируется.
- Каждый диспетчernый act сессии проходит capability-авторизацию
  (fail-closed) без ослабления policy/lease/identity/guard.
- Закрытие окна цели, отказ фокуса/указателя — typed retryable события с
  replan по свежему наблюдению; частичный ввод остаётся fail-closed.
- Packaged acceptance: полный Office-цикл (создание → readback →
  независимый readback → адресная правка → receipt) и handover native
  фокуса между агентами.

## Команды проверки

```
cd desktop/windows
node --test test/*.test.cjs            # 514/514
node --check executor-bridge.cjs
node --check browser/native-acceptance.cjs
pnpm exec prettier --check desktop/windows
# packaged GUI acceptance (disposable Electron, CI/владелец):
# см. ci/gui-acceptance-live.cjs и существующий workflow "Windows desktop"
```

## Раздельные метки среды

- **mock/fixture**: 514 unit/suite тестов (планнер — fixture, Electron не нужен).
- **disposable Electron**: стадии native-acceptance (office-cycle,
  lease-handover, device-lease) — выполняются CI job'ом "Windows desktop"
  / `ci/gui-acceptance-live`; локально в этой сессии не запускались.
- **Ноутбук владельца** (настоящий установленный клиент с моделью,
  takeover в середине, обрыв+restart): не выполнялся — требуется
  назначенная живая приёмка; код и runnable-стадии подготовлены.

## Открытые ограничения

- Live-приёмка с моделью (документная + браузерная задача с takeover) —
  вне этой сессии; владелец запускает установленный клиент.
- Системный диалог/UAC обрабатывается как typed retryable событие
  (occlusion/window_changed); UAC/secure desktop —
  COMPUTER_DESKTOP_UNAVAILABLE, участие пользователя обязательно
  (задокументированное ограничение README).
- executor-target `NATIVE_FOCUS_OPERATIONS` содержит контрактные имена
  (click_at/key/computer_*) — согласованы с мостом через алиасы в тестах;
  серверная сторона (StarsRunnerLease) — зона Harness 1.
