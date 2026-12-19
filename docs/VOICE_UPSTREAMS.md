# Kosmora voice assistant

Manual start by default. In the open browser panel, users can explicitly enable name-gated listening. The default is Космора (also Kosmora), replaced by one chosen name stored per browser owner. Saying the name alone allows one follow-up within eight seconds. The gate filters final transcripts before chat dispatch, not audio before browser recognition. Hiding the tab mutes this mode. The browser may send audio to its recognition service. Quick commands bypass the chat model. A single timer (1 second to 24 hours) lasts only while the assistant stays open. Suspended devices can deliver alarms late.

## Upgrade path

[Product roadmap and acceptance scenarios](product/JARVIS_ROADMAP_RU.md)

VoiceAssistant accepts a recognitionSource factory. Keep browser recognition as default. A later, separately installed desktop bridge can adapt OpenJarvis TranscriptionResult.text to one final result per active recording. Cancel capture on abort, discard stale callbacks, send no audio before permission. Reuse existing Koswork approvals and emergency stop. Ordinary chat must never gain OS access. The Windows pilot below is independent of this general-purpose transcription path.

## Windows one-shot wake pilot

Opt-in only. Requires the Windows tray, the matching Electron build and web panel, plus a separate local runtime. In a trusted local folder, create a Python 3.12 x64 virtual environment named `.venv`. Install `vosk==0.3.45` and `sounddevice==0.5.2` in it. Extract the [Russian Vosk model](https://alphacephei.com/vosk/models/vosk-model-small-ru-0.22.zip) into the same folder as `vosk-model-small-ru-0.22`. Verified archive SHA-256 `961d5ff98a17f4aa6de69864d0aa71fa5bac682301d2b5d17a3f24c5c99a46d4`. Pass that parent folder as an absolute `KOSMORA_VOICE_HOME` to the desktop process. No dependency installation or download at launch.

Select a Russian name in the voice panel, start background listening and approve the native prompt. The panel may stay minimized. One command, a 30-minute timeout, manual cancellation, session lock, suspend or navigation ends the lease. The helper emits only bounded status and action codes. A standalone name opens one 8-second follow-up. Windows supports time, date, help, timer status, cancellation and preset timers (1, 2, 5, 10, 15, 30 or 60 minutes). Timer state belongs to the open voice panel. A local Russian synthesis voice is required for spoken responses. Otherwise answers remain on screen. No arbitrary text, tool execution, general dictation or authentication by voice. The tray can revoke listening. Custom names depend on the model vocabulary. A 16 kHz mono input device is required.

Synthetic development check with Windows Irina and Pavel, 38 WAV files per name. Космора improved from 11/14 to 13/14 positives, 0/24 negative triggers. Луна matched 2/2 positives, 0/36 negative triggers. This tuning set is not a general accuracy benchmark. Expanded synthetic check with both voices at rates −2, 0 and +2 (126 samples, some overlap with tuning): 43/48 expected actions, two wake-only results instead of a date, three missed standalone names, 0/78 negative triggers. Separate replay through Node and the Python worker confirmed an ignored Джарвис followed by Космора and Сколько времени. Run test/test_voice_wake.py for deterministic follow-up logic without a microphone. Real microphone, packaged app, tray, suspend and lock flows still require live acceptance.

## Source inventory

Links pin reference snapshots. Only the xarmaq grammar is adapted. Ship [the MIT notice](../apps/web/public/third-party/jarvis.txt) with the web build. Before importing any additional code, check its license, notices, dependencies and voice/model rights separately.

| Snapshot                                                                                                                          | Root license review            | Use                            |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------ |
| [open-jarvis/OpenJarvis](https://github.com/open-jarvis/OpenJarvis/tree/4faf0f1f140b8188908099da8d7f1072a8cc559e)                 | Apache-2.0                     | Reference only                 |
| [xarmaq/Jarvis](https://github.com/xarmaq/Jarvis/tree/80bd66f654e1f17e86350d9d27a8473924c51ae9)                                   | MIT                            | Time and timer grammar adapted |
| [riwvv/Jarvis](https://github.com/riwvv/Jarvis/tree/8ee7b4cf55bf2f4e37957fc91fcc8c7a4757d003)                                     | MIT                            | Reference only                 |
| [casha-cashu/jarvis](https://github.com/casha-cashu/jarvis/tree/f2c8fccb0fe0b72af0eefeaa83817f08a9408d66)                         | MIT                            | Reference only                 |
| [janvarev/Irene-Voice-Assistant](https://github.com/janvarev/Irene-Voice-Assistant/tree/adb469ed045bfbc2de30b9b0bfa773cd2f7250bc) | MIT (check bundled components) | Reference only                 |
| [RustamovAkrom2/Jarvis](https://github.com/RustamovAkrom2/Jarvis/tree/bc60e95b0274285f0a900a833bec9c810aaea51e)                   | MIT                            | Reference only                 |
| [german-webdev/jarvis](https://github.com/german-webdev/jarvis/tree/37849cbc05fad7ba079c6726d2adc32939c5e0ae)                     | No explicit license — excluded | Reference only                 |
| [SYSTRAN/faster-whisper](https://github.com/SYSTRAN/faster-whisper/tree/995f3adf91af05bd1f2c1c0646f383e2aa58e918)                 | MIT                            | Reference only                 |
| [pipecat-ai/pipecat](https://github.com/pipecat-ai/pipecat/tree/a5dc0dd4782b5df7a6750de03d47fa6d44b2a832)                         | BSD-2-Clause                   | Reference only                 |
| [k2-fsa/sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/tree/5c2d86aa783709481a41b3a118e9faf75b67c11a)                         | Apache-2.0                     | Reference only                 |
| [livekit/agents](https://github.com/livekit/agents/tree/35ad2fe58cfece5de1b05b0d4d8036a86267e4e2)                                 | Apache-2.0                     | Reference only                 |
| [alphacep/vosk-api](https://github.com/alphacep/vosk-api/tree/62eff59f481bed86f32c16f0b5748902fee6a8f6)                           | Apache-2.0                     | Reference only                 |

## Windows foreground conversation

Use the same local Vosk environment as the wake pilot. The separate “Позвонить помощнику” button requires a native opt-in for up to 15 minutes. Stay in the foreground. The desktop client holds one Russian model per call. The Python worker opens the input stream only for listening or interruption detection. It saves no audio. A completed utterance goes through the existing voice intent and chat handlers. Ordinary questions use the current chat provider and may consume tokens. The wake-only consent grants no permission for this path.

- While waiting for a chat reply the microphone pauses. During playback only стоп, тихо, замолчи, хватит and остановись can signal interruption. Wait for listening to resume before speaking the next request. Other speech during playback is discarded.
- Mute invalidates the current turn. Closing, losing focus, minimizing, changing document, locking Windows, suspending or losing the worker ends the conversation. A 60-second capture timeout closes the session without sending partial speech. Reopening requires fresh consent. Previously submitted chat requests may still complete.
- Verify with Node tests in desktop/windows/test/voice-dialog.test.cjs and Python unittest discovery for test_voice*.py. The development replay used synthetic Pavel/Irina WAV input through the worker and Node controller into the Chromium panel, with simulated IPC, chat response and speech output. It exercised two interruptions, three user phrases, two chat sends and a local date answer. No physical audio device, installed Electron build, live provider or real acoustic echo was tested in this replay.

## Voice shortcuts and Koswork desktop handoff

Arithmetic, percentages and relative dates are parsed locally from a single complete phrase. Examples include «Посчитай пятнадцать процентов от двухсот» and «Какое число завтра?». Other questions follow normal chat routing. Speech output skips fenced code and URL targets, and the voice panel supports previewing available voices.

In a Windows Koswork project, «Задача для компьютера найти таблицу» ends the call and opens an editable local draft. Only the explicit action button invokes the existing desktop consent flow. Ordinary chat has no voice handoff to the computer. The browser test used a simulated desktop bridge; no real file operation was performed.

## Device agenda

«Напомни через пять минут проверить отчёт», «Будильник на семь тридцать» and «Запусти секундомер» are handled locally during foreground dialogue. The page owns its one-shot alarms, reminder list and stopwatch, separately from the existing panel timer and server schedules. Device storage uses the authenticated draft scope; without it, data is in memory only. Reminder labels are stored in plain text on this device. No cross-device synchronization. Due items remain until dismissed or snoozed. The page must be running for an on-time alert. With the app closed, missed items appear on return. Audio and system notifications depend on browser policy and existing permission.

Direct commands such as «Открой калькулятор» and «Запусти блокнот» use the same review path as explicit PC goals. They do not issue shell commands. Test the voice handoff with a permitted Koswork project and the Windows consent window. A mock handoff does not verify actual program launch.

## Voice panel acceptance and local storage

- The active account has a local agenda and a separate notebook on this device. Try «Заметка купить кофе», «Прочитай заметки», «Запомни команду отдых это таймер на пять минут» and «Выполни команду отдых». Reload, inspect the same deadline, switch accounts, return and cancel. The agenda signals while the app is running and shows overdue entries on return. It cannot wake a powered-off machine. Browser recognition may use an external speech service. Notebook entries use localStorage, not a secure vault.
- «Найди чат смета» uses chat history. «Найди в интернете Марс», «Новости науки» and «Какая погода в Москве» use web search. Weather links are search results, not validated measurements. Check live search availability separately. Only automatic reply playback can be shortened. «Прочитай ответ» uses normal playback.
- The Windows client loads native workers from resources/app.asar.unpacked. The Python environment and Russian model remain separate. Before shipping, verify the actual installed client against the matching web revision, microphone permissions, wake and stop, lock and resume, device change, echo, refusal and offline behavior. A synthetic replay does not test physical capture.

## Windows voice regression, 2026-12-19

Run the following from desktop/windows with the local voice runtime in PowerShell.

```powershell
$python = Join-Path $env:KOSMORA_VOICE_HOME '.venv/Scripts/python.exe'
$model = Join-Path $env:KOSMORA_VOICE_HOME 'vosk-model-small-ru-0.22'
& $python -I -B -X utf8 ci/wake-replay.py $model --worker dist/win-unpacked/resources/app.asar.unpacked/voice-wake.py
& $python -I -B -X utf8 ci/voice-mic-check.py $model --worker dist/win-unpacked/resources/app.asar.unpacked/voice-wake.py
```

Replay requires pwsh, Microsoft Irina and Microsoft Pavel. It synthesizes 32 phrases at five speeds per voice in memory. The previous packaged worker missed five isolated name calls and activated once on «космодром». The revised worker passed 50 addressed and 270 negative cases on this machine. This is a tuning set, not an estimate of real-world accuracy. The separate mic check requires explicit input and makes no desktop actions. Real speech, sleep/resume, and live control remain unverified.

In the Chromium fixture, a voice desktop draft required a user click in Koswork. Only one dispatch was allowed per card. Cancellation for the same project and request was readable locally, unrelated results were ignored. Closing the card does not stop native execution. Use Stop in the Koswork window.

## Voice readback of Koswork files

«Прочитай результат» checks the completed task's files using the owner-scoped download route. All downloads must match the draft bytes, including line endings. Missing access, redirects, incomplete data or cancellation suppress readback. Only local speech is allowed for this content. A match establishes download consistency, not factual quality or successful saving to a user's folder.

Local acceptance on 2026-12-19 covered 92 voice tests and 99 manager-work tests. A separate Fastify injection run with the synthetic manager-work fixture connected the web verifier to the download handler for result.md and checked wrong-project and changed-content refusals. Chromium with simulated speech and HTTP exercised match, mismatch and cancellation at 360 and 1100 px. Live owner, physical desktop and provider acceptance remain separate.
