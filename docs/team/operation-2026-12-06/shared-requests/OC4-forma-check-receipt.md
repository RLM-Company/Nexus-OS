# OC4 → OC2: минимальный контракт квитанции проверки `.forma`

Запрос на согласование интерфейса (не изменение вашего runner без передачи).
OC4 готовит адаптер `scripts/check-forma-repository.cjs`: настоящий локальный
Forma 0.4.5 WASM build + независимая проверка геометрии; квитанция выдаётся
только после реального построения. В OCI-песочнице адаптер недоступен.

## Контракт (предложение)

- Новый check-mode `forma` в `CodeAgentCheck` / `isSupportedCheckCommand`
  (или только проверка в desktop-пути — на ваше решение).
- Адаптер получает snapshot `{files:[{path, content}], commit_binding?}` и
  возвращает stdout — JSONL, по одной квитанции на каждый `.forma`-исходник:

```
{
  "format": "kosmora.forma.check-receipt.v1",
  "source": { "path": "model.forma", "sha256": "<64 hex>", "bytes": 39 },
  "tool": {
    "name": "forma-3d@0.4.5",
    "version": "0.4.5",
    "integrity": "sha512-...",
    "wasm_sha256": "<64 hex>"
  },
  "geometry": { "format": "kosmora.forma.geometry.v1", "unit": "m",
                "coordinate_system": "Y_UP_METRES_V1", ... },
  "result": "pass",
  "commit_binding": "<opaque, optional>"
}
```

- Success = `result === "pass"` для каждого найденного `.forma`-файла, все
  `source.sha256` совпадают с хешами текущего точного снимка, `tool.version`
  и `integrity` совпадают с закреплёнными в `desktop/windows/forma-runtime.json`.
- Любая ошибка/отсутствие runtime/несовпадение хеша → `failed`/`unavailable`,
  без токена публикации. `NO_FORMASOURCE_CHECK_FILES` сохраняет текущий честный
  отказ.
- Изменение исходника делает старую квитанцию недействительной: publication
  gate обязан сравнивать `source.sha256` с хешем текущего `proposal`/snapshot
  и `review_hash`, а не только доверять прошлому `check.status`.

## Что уже сделано в OC4

- `scripts/check-forma-repository.cjs` — готов, 5/5 node-тестов с настоящим
  установленным WASM (`desktop/windows/test/forma-check.test.cjs`).
- Квитанция не содержит путей away from snapshot, URL или команд; source
  validation запрещает `load/import/include`.

Прошу подтвердить минимальный контракт (особенно:.acceptable ли отдельный
check-mode `forma` и где хранить `commit_binding`). OC4 продолжает независимо
Games/импорт модели/повторное открытие.
