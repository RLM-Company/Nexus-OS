# E01–E04 — Model Gateway provider pool

Base: D, 2e72eb3daa37ee56d51321642a43412de2c72bef. Existing primary MODEL_* configuration stays in place. No additional key, paid request or deployment is needed for this slice.

- Additional routes are disabled unless explicitly enabled by the operator. They require a matching active, unexpired registry entry and independent secret environment reference. No credentials in configuration JSON or status response.
- More than one model per provider is supported. Routing excludes unbound models. Explicit provider fallback order can only select configured, eligible routes before dispatch; an uncertain external result must not trigger an automatic paid replay. Mock fallback is disabled in production.
- In-process admission per provider: default 8 concurrent and 60 admissions per minute. Configurable bounds. This is not a distributed tenant quota or billing reconciliation.
- Both text transports refuse redirects. An aborted stream cannot publish a late completion.
- Read-only authenticated owner endpoint GET /api/v1/model-runtime/providers exposes configured routes, not verified availability. No keys, URLs, other account data or paid probes.
- Existing one-provider setup remains the default. Management is operator environment configuration; a dedicated admin GUI and runtime hot-switch are not delivered in this slice.

## Operator example (disabled; no live claim)

```sh
MODEL_ADDITIONAL_ROUTES='[{"providerId":"reserve","modelId":"reviewed-model","protocol":"openai-compatible","baseUrl":"https://provider.example/v1","secretEnv":"MODEL_PROVIDER_KEY_RESERVE","enabled":false}]'
MODEL_PROVIDER_MAX_CONCURRENT=8
MODEL_PROVIDER_REQUESTS_PER_MINUTE=60
```

Later add the verified model to the selected registry, provision the secret outside Git, set enabled true, optionally set MODEL_FALLBACK_PROVIDERS=reserve, and restart on an approved environment. Do not copy a primary credential to another origin. Do not mark a provider active without evidence. Current live keys and availability are not verified here.

E05–E14 remain subsequent work; CI/independent review and real acceptance remain required.
