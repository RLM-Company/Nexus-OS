# F — Voice infrastructure

Jarvis will be connected later by the owner. This slice adds no new provider, credentials, assistant execution or paid calls.

- Reuses existing media transcription and synthesis, including explicit paid consent, audio validation, owner budget, durable media receipts and cancellation.
- Turn-based session API: one session per owner, bound to authenticated browser session and privacy epoch; up to 32 turns, one active turn at a time, 15-minute expiry, bounded global session count.
- Retry of a turn returns its existing job; changed payload conflicts. Closing a session cancels its pending jobs. Sessions are ephemeral; no extra audio or transcript storage.
- Versioned handoff returns a completed transcript only from its own session. It does not execute a command or grant authority. Jarvis is explicitly not connected.
- Capability endpoint distinguishes configured STT/TTS from an unavailable assistant and realtime transport.

## Pending

Browser recording and playback UI already exist separately; wiring the new session protocol to the client, streaming audio, full-duplex calls, wake word, device integration and the Jarvis adapter implementation remain future work. No claim of live STT/TTS availability. Existing media history and privacy controls still govern durable jobs. Session expiry is checked on access; process shutdown cancels outstanding jobs.

F acceptance includes media and voice fixtures, previous Manager integration regression, and full CI. No main merge or deployment.
