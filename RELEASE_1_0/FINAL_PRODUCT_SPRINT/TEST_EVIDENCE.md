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

## Windows · передача #1093 · 20 декабря 2026

Входной SHA c7c904f4afef8f69c21ace7971241ee85b25a7db · [CI PASS](https://github.com/RLM-Company/Nexus-OS/actions/runs/50589475865).
PowerShell, Node 26.13.0, pnpm 11.19.0. Путь хранилища ниже локальный, на другом компьютере использовать свой установленный workspace.

```powershell
$env:pnpm_config_verify_deps_before_run='false';$env:pnpm_config_virtual_store_dir='D:/Kosmora-task-cache/block-i-20261212/pnpm';$env:pnpm_config_manage_package_manager_versions='false';
$files=Get-ChildItem packages/core/test -Filter 'stars-*.test.ts'|ForEach-Object {"test/"+$_.Name}
pnpm.cmd --filter @cosmora/core exec vitest run @files
$files=Get-ChildItem apps/api/test -Filter 'stars-*.test.ts'|ForEach-Object {"test/"+$_.Name}
pnpm.cmd --filter @cosmora/api exec vitest run --testTimeout=30000 @files
pnpm.cmd --filter @cosmora/web exec playwright test -c playwright.stars-scale.config.ts
```

- Core — 18 файлов, 97/97 за 12,30 с. API — 38 файлов, 101/101 за 36,46 с. Маска с дефисом исключает developer-stars-api.test.ts и stars05-transfer-loop.test.ts.
- Chromium — карта со 100 синтетическими агентами 1/1, сам сценарий 15,4 с.
- Ошибочный первый вызов API с разбитым параметром запустил лишние наборы. Остановлен и в результат Stars не включён.

### Изменение поверх входного SHA

```powershell
pnpm.cmd --filter @cosmora/web exec playwright test e2e/research-canvas.spec.ts e2e/work-plan-reuse.spec.ts --workers=1
pnpm.cmd --filter @cosmora/web exec playwright test e2e/research-canvas.spec.ts e2e/work-plan-reuse.spec.ts --grep "K-chain|Work pins|restores a selected report|research copy keeps" --workers=1
pnpm.cmd --filter @cosmora/web exec playwright test e2e/research-breakthrough.spec.ts e2e/research-canvas.spec.ts --grep "an unavailable search|restores a selected report|K-chain" --workers=1
```

Первоначальный вариант дал 18/20. Все семь Work прошли, в том числе Work pins. На холодном dev-сервере восстановление отчёта по URL не уложилось в 30 с на проверке фокуса. Дополнительный эксперимент повторного импорта DOCX из Research не получил ожидаемое сообщение редактора. Импорт из этого окна не подтверждён, его нужно исследовать отдельно.

В итоговом K-chain Chromium получает фиктивный отчёт, сохраняет правку в локальном Canvas, перечитывает после reload, скачивает DOCX, переносит прочитанный текст вручную через поля редактора презентаций и скачивает PPTX. В word/document.xml и ppt/slides/slide1.xml проверены уникальный вывод, ссылка и экранированная правка. POST к research/messages/runs не наблюдались. На выборке из четырёх прошли K-chain (23,7 с), сохранение версий и Work pins. Холодное восстановление по URL повторно достигло лимита. Таймауты не менялись.

Последняя команда на уже загруженном приложении — 3/3. Отказ поиска 23,6 с, восстановление отчёта с фокусом 21,6 с, K-chain 24,6 с. Холодный старт остаётся риском на Windows.

```powershell
pnpm.cmd --filter @cosmora/api exec vitest run --testTimeout=30000 stars test/code-agent-workbench.acceptance.test.ts test/document-answer-checkpoints.test.ts
pnpm.cmd --filter @cosmora/api exec vitest run --testTimeout=30000 stars test/code-agent-workbench.acceptance.test.ts test/document-answer-checkpoints.test.ts --maxWorkers=3
```

С обычной параллельностью 110 прошли, 2 упали, 1 пропущен. Таймауты хуков document-answer-checkpoints и stars-trigger-routes, HTTP 400 вместо 201 в developer-stars-api.test.ts:84. На трёх процессах 42/42 файла, 113/113 за 118,28 с (105 Stars и 8 дополнительных, включая восстановление 576 страниц PDF). Счётчики пересекаются с набором 101, складывать их нельзя. Причина разового 400 не установлена. Конфигурация CI не менялась.

## Сведение 0233ce37e8d662bc09a1ef65da21df462308c0eb

- [CI](https://github.com/RLM-Company/Nexus-OS/actions/runs/50600963837) выявил нестабильность прерывания речи. Синтетический голос заканчивал реплику через 900 мс. В исправленном сценарии завершение поступает после прерывания. Сохранены проверки числа реплик и запусков микрофона.
- [I03 release-batch](https://github.com/RLM-Company/Nexus-OS/actions/runs/50601223303) — FAIL, 422 NO_ASSIGNEES до исполнения. Входной отчёт показывает ноль запросов до Stars и started_unconfirmed для миссии. Итоговый расход не подтверждён. Не повторять платный запуск автоматически.
- В синтетической иерархии владельцу и руководителю явно назначены две зоны в одном тестовом проекте. Политика доступа сохранена. Добавлены проверки отказа при другом проекте и при отсутствии зоны у руководителя.
- Windows после исправления — 8/8 и 3/3 соответственно. Для нового SHA требуется независимая проверка CI и stars-preflight без генерации.

```powershell
pnpm.cmd --filter @cosmora/core exec vitest run test/stars-hierarchy.test.ts
pnpm.cmd --filter @cosmora/web exec playwright test e2e/composer-controls.spec.ts --grep "interrupts playback" --repeat-each=3 --workers=1
```
