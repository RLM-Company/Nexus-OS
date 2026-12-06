# DS2 delivery — 6 декабря 2026

Исполнитель: Harness 2 (DS2). Ветка `team/ds2-desktop-runtime-20261206` от актуального `origin/main` `90adb284`.
Документы прочитаны полностью: `docs/team/operation-2026-12-06/COMMON_RU.md` (из `coordination/team-loops-20261206`),
корневой `AGENTS.md`, `AGENTS.md` подкаталогов, `UI_RULES.md`,
`RELEASE_COMPLETION_SCOPE_2026-12-03_RU.md`, `PRODUCT_FOCUS_2026-12-04_RU.md`,
`DEVICE_VOICE_INVENTORY.md`.

## Карта области и выбор пути

Windows 0.29.0 уже реализована и не переписывалась. Инвентаризация показала:

- connection/reconnect, native helper, CAS-аренда, confirmation gate, fence и
  machine-readable receipts protecting result уже есть и покрыты тестами
  (69/69 в выборочном прогоне desktop-тестов);
- голосовые intents и state machine уже существуют в web, но machine не была
  подключена к живому UI и не знала о потере связи/транспорта.

Самый важный незакрытый сквозной путь: **потеря связи во время голосового ввода
не должна приводить к повторному действию, а восстановление не должно
продолжать платную/внешнюю работу без явного решения**.

## Решение и изменения

- `apps/web/src/app/voice/voice-agent-core.ts` — новые состояния `link_lost` и
  события `link_lost` / `link_restored`; потеря связи инкрементирует `turn`,
  поэтому поздние TTS/task callback'ы provably dropped; сохраняется
  `link_lost_from`, чтобы автоматически возобновляться только из безопасных
  состояний; незавершённая задача требует явного `stop`/терминального события.
- `apps/web/src/app/voice/voice-assistant.tsx` — команда привязана к живому UI:
  при неуспешной отправке фразы включается `link_lost`, ввод блокируется,
  повтор не выполняется; кнопка «Восстановить связь» — явное продолжение.
- `apps/web/src/app/voice/voice-agent-core.test.ts` — 3 новых сценария
  (блокировка и late callbacks, безопасное восстановление, незавершённая работа).

Границы соблюдены: не менялись права/политики, Forma/OC4, sidebar/chat/logo,
общая оболочка, VPS и production. Новое приложение не создавалось.

## Проверки (точный head SHA `118c97f415cf2233c5def8660d191dc508883de2`)

```
apps/web: tsc --noEmit --incremental false        exit 0
apps/web: vitest voice-agent-core.test.ts         7/7
prettier --write (3 изменённых файла)              clean
desktop window: node --test (69 выборочных тестов) 69/69
```

Полный CI точного head: run `47670064669` — 3/3 pass
(Verify monorepo 10m18s, Browser acceptance 21m54s, Code sandbox isolation 2m12s),
mergeStateStatus CLEAN/MERGEABLE. PR: https://github.com/RLM-Company/Nexus-OS/pull/807.

## Фикстуры и живые исполнения

- Фикстуры: чистые переходы state machine, выборочные desktop node-тесты.
- Живое Executable/Native acceptance не выполнялось: в текущей среде нет
  реального Windows-сеанса/Electron-окна с активным Kosmora-сервером и
  микрофоном. Это отдельный blocked_external пункт, а неclaims готовой live-приёмки.

## Остатки

1. Полный CI точного head и PR — выполнены (см. выше); merge не performed, ожидает владельца/интегратора.
2. Живая приёмка на ПК владельца — blocked_external: требует реального сервера,
   микрофона и активного Windows/Electron-сеанса. Минимальное воспроизведение:
   прервать отправку фразы (сеть/401), убедиться, что ввод заблокирован и
   повторного POST нет; восстановить связь кнопкой и проверить в чате, что
   исходная фраза не была доставлена дважды.
