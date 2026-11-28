# DELIVERY — 10_HARNESS voice-agent (срез 1)

- **База:** main `132e609d7c6c47b13097437e3b56fe2bb5187ed7`.
- **Ветка:** `completion/voice-meetings-20261128`, изолированный worktree `voice-meetings`.
- **PR:** [#710](https://github.com/RLM-Company/Nexus-OS/pull/710) — `MERGEABLE / OPEN`.
- **HEAD SHA:** `c501f3b15037c8a194bc88410f3bc39916238629` (срез 1: `1889043b`; срез 2: `c501f3b1`).
- **CI точного SHA:** run `46199772120` — 3/3 pass (`Browser acceptance` 15m38s, `Verify monorepo` 6m29s, sandbox).
- **Статус:** готово к интеграции по срезам 1–2; реальный meeting adapter — следующий шаг.

## Что сделано

- `packages/core/src/voice-agent.ts` — чистая машина: idle/listening/processing/
  executing/speaking + mic_denied/mic_error; turn counter, поздние callbacks
  provably dropped; `local_handled` для локальных команд.
- `packages/core/src/voice-intents.ts` — локальные intents без вызова модели:
  navigate/dictate/find_chat/speak_reply/stop_speaking/stop_task;
  `create_task` — только с явным подтверждением; unknown остаётся локально.
- `packages/core/src/meeting-agent.ts` + `meeting-adapter.ts` — раздельные
  разрешения (listen/write/transcribe/speak/create_task) с мгновенным отзывом,
  transcript, итоги с таймкодами/решениями/задачами; расширяемый adapter
  интерфейс + synthetic local-recording adapter с явной меткой `real: false`.
- `apps/web/src/app/voice/` — машина и intents живут рядом с UI (webpack
  production не резолвит runtime-subpath workspace-пакетов); voice-assistant
  обрабатывает intents до отправки в чат, состояние отражено в label/aria-live.
- Подробная инвентаризация и сравнение STT/VAD — в BACKLOG.md.

## Срез 2 — голос → задача рабочих режимов

`create_task` intent никогда не отправляется автоматически: при открытом проекте
assistant показывает явную пару «Поставить задачу / Отменить», и только по
подтверждению задача уходит в существующий Work API
(`POST /api/v1/projects/:id/work`, `client_request_id` идемпотентен,
`worker_role: analyst`, общие права). Без проекта — честное сообщение о
недоступности голосовой постановки. Поздние действия после stop уже
отбрасываются turn counter'ом машины.

## Проверки

```
web voice tests 5/5 · core meeting tests 3/3
typecheck/lint core+web · prettier · check-secrets — green
@cosmora/web production build (webpack) — green locally
CI #710 точного SHA: 3/3 pass
```

## Ограничения и дальнейшие шаги

- Голос → задача рабочих режимов: intent `create_task` распознаётся и требует
  подтверждения, но отправка в Koswork/Koscode/Stars API — следующий срез.
- Meeting: синтетический adapter доказывает интерфейс; реальный поддержанный
  adapter и живые участники — после credentials и назначенного допуска.
- whisper.cpp/silero-vad закреплены как кандидаты (MIT, активны); не подключены
  к runtime в этом срезе.
- Живые провайдеры/VPS/устройства не использовались; synthetic/live разделены.
