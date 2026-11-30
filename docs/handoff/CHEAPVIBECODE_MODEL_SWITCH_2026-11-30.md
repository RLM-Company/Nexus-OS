# CheapVibeCode model switch — 2026-11-30

Owner scope: replace the development model across the local OpenCode, Harness
profiles and Kosmora configuration with the strongest currently listed option
at coefficient 0.001. No VPS deployment was performed.

## Selection

- Model ID: `nemotron-3.5-super-vl`.
- Live authenticated `/v1/models`: multiplier and base multiplier 0.001;
  context 1,048,576; maximum output 131,072; text/image input;
  tools and streaming advertised.
- Live public catalog: published quality index 14, versus Ultra 12 and Lightning 6.
  GLM 5.3 Flash is now 0.2. These are provider-published comparisons, not our
  independent quality benchmark. Prices and availability can change.
- A text probe returned `KOSMORA_OK`.
- A forced tool probe returned `check_connection` with `{ "status": "KOSMORA_OK" }`.
- Response model field: `nvidia/nemotron-3.5-super-vl:free`.
  This identifies the upstream route; it does not prove zero CheapVibeCode charges.

## Kosmora environment

```dotenv
MODEL_PROVIDER=openai-compatible
MODEL_PROVIDER_ID=cheapvibecode
MODEL_BASE_URL=https://ru.cheapvibecode.ru/v1
MODEL_NAME=nemotron-3.5-super-vl
MODEL_REGISTRY_PATH=config/model-registry.cheapvibecode.nemotron.v1.json
```

Use the existing secret outside Git. The registry preserves the existing privacy
restrictions; structured output is not claimed. Its discovery expires after seven
days and requires revalidation. Quality/latency tiers are conservative routing
metadata, not measured benchmark scores.

## Local changes

- OpenCode default points to `cheapvibecode/nemotron-3.5-super-vl`;
  the model was added with text/image modalities and documented limits.
- Harness root, desktop and web patch layers use the same model ID.
- Existing provider IDs, credentials and permissions remain in place.
- The Kosmora local `.env` used by acceptance bootstraps, its registry and both
  bootstrap model overrides were updated. Historical results remain unchanged.
- Timestamped backups were made before changing local configuration.

OpenCode's `models` command successfully loaded and listed the new entry.
Previously pinned sessions may retain their explicit old model selection:
select the new model in those sessions, or start a new session. Applications
already running must reload their configuration. No active work was terminated.

Media generation models are separate and were not replaced by a text model.
No live Kosmora deployment or full application acceptance is claimed here.
