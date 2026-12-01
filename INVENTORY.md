# ЦИКЛ 1 — ИНВЕНТАРИЗАЦИЯ ПОСТАВОК

База main: `1e0cea3df2140884700421a25f4a787d78b93d03` (проверена: `git rev-parse origin/main` = 1e0cea3d)
Источники: docs/team/operation-2026-11-29/AUDIT_RU.md, DELIVERIES.json, INTEGRATOR_PROMPT_RU.md

## Реестр всех 12 открытых PR + 2 слитых волны

| № | ID назначения | Зона | PR | Head | Статус | CI | Ветка | В main? |
|---|---|---|---|---|---|---|---|---|
| 1 | 07_OPENCODE | Медиа/презентации | — | — | НЕ НАЙДЕНА | — | — | — |
| 2 | 10_HARNESS | Голос/встречи | #710 | 2a09cfde...1661 | OPEN | падение CI | completion/voice-meetings-20261128 | — |
| 3 | 04_OPENCODE | ПК/браузер/Windows | #709 | 89ef5f67...ebefc01a | OPEN | падение CI | completion/desktop-browser-20261128 | — |
| 4 | 02_OPENCODE | Автоматизация | #712 | 684d3e4d...4f24d93f | OPEN | зелёный | completion/automation-20261128 | — |
| 5 | 03_OPENCODE | Интеграции | #717 | bcf0648a...0a42c | OPEN | зелёный | completion/integrations-20261128 | — |
| 6 | 05_OPENCODE | Koscode | #713 | 2c5af932...42a56371f6 | OPEN | зелёный | completion/koscode-20261128 | — |
| 7 | 06_OPENCODE | Games/Sites | #711 | e57c7fb4...42e61c | OPEN | зелёный | completion/games-sites-20261128 | — |
| 8 | 08_HARNESS | Stars | #716 | ee9e0f68...89c9673dbc | OPEN | зелёный | completion/stars-20261128 | — |
| 9 | 09_HARNESS | Память/Skills/файлы | #719 | 195d3203...19753 | OPEN | зелёный | completion/memory-skills-files-20261128 | — |
| 10 | 11_CODEX | Developer API | #708 | 1249bad4...85899 | OPEN | зелёный | completion/developer-api-20261128 | — |
| 11 | 01_DEVELOPER | Research | #707 | 6e49040d...01edee | OPEN | зелёный | completion/research-20261128 | — |
| 12 | EXTRA | Скорость | #715 | 1f5f6047...fc5c8090 | OPEN | зелёный | dot/kosmora-speed-benchmark | — |
| 13 | EXTRA | Ред. стандарт | #720 | ae9aa2a6...f180e009774 | OPEN | зелёный | feature/kosmora-writing-quality | — |
| 14 | — | Orbit | #714 | 39e4e190...53ea03 | MERGED | зелёный | design/apple-workspace-20261128 | УЖЕ В MAIN |
| 15 | — | Native services/MCP | #718 | d80e4119...512d0 | MERGED | зелёный | feature/integration-directory-20261129 | УЖЕ В MAIN |
| 16 | — | OAuth/инструменты чата | #721 | f9ec1939...03a663 | MERGED | зелёный | feature/integrations-accounts-20261129 | УЖЕ В MAIN |

## Диспозиция (заполняется в Цикле 1)

include / adapt / already-present / blocked / missing / вернуть на доработку

## Заблокировано внешней зависимостью

- 07_OPENCODE: медиа-поставка не найдена — владелец ссылку не восстановит; сохранить #689 и MediaService
- #709: Windows packaged office-cycle падает COMPUTER_CANCELLED (fix уже в PR #709, но CIまだ не пройден после fix b2657e08)
- #710: document-library.spec.ts:143, PDF из ZIP 400 вместо «Страниц с текстом: 1 из 1»

## Уже в main (не дублировать)

- #714 Orbit — apple-workspace (слито)
- #718 native services/MCP — integration-directory (слито)
- #721 OAuth/service accounts — integrations-accounts (слито)

## Старые открытые PR на проверку дублей

- #330, #380, #650, #684 — проверить, не влиты ли уже в main
