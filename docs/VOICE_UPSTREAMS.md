# Kosmora voice assistant

Manual start by default. In the open browser panel, users can explicitly enable name-gated listening. The default is Космора (also Kosmora), replaced by one chosen name stored per browser owner. Saying the name alone allows one follow-up within eight seconds. The gate filters final transcripts before chat dispatch, not audio before browser recognition. Hiding the tab mutes this mode. The browser may send audio to its recognition service. Quick commands bypass the chat model. A single timer (1 second to 24 hours) lasts only while the assistant stays open. Suspended devices can deliver alarms late.

## Upgrade path

[Product roadmap and acceptance scenarios](product/JARVIS_ROADMAP_RU.md)

VoiceAssistant accepts a recognitionSource factory. Keep browser recognition as default. A later, separately installed desktop bridge can adapt OpenJarvis TranscriptionResult.text to one final result per active recording. Cancel capture on abort, discard stale callbacks, send no audio before permission. Reuse existing Koswork approvals and emergency stop. Ordinary chat must never gain OS access. No native background wake-word detector, desktop speech bridge or model weights shipped here.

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
