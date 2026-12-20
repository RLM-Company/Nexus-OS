# DEFECTS — final product sprint

Приоритеты: P0 loss/уязвимость/списания; P1 основной сценарий; P2 деградация; P3 косметика.

## Исправлено

- P2 (UNIFIED_REVIEW_GATE): черновики Agent Studio терялись при reload — добавлен bounded localStorage (3/3).
- P1 (DESIGN_DEBT): состояние AgentRoom при смене режима — перекрыто существующим e2e + новым reload-safe drafts.
- P2: новый toggle карты ломал role=button query Stars e2e — переведён на role=switch.
- P2: A09 pending_result не видел агентов в working — исправлено (3/3).
- P2: тяжёлый A04 e2e вызывал таймауты в чужом shard — вынесен в dedicated suite.
- P2: client bundle падал из-за node:crypto — добавлен browser-safe subpath @cosmora/core/stars-browser.
- P2: lint control-regex, typecheck и prettier находки в новых файлах — исправлены.

## Не закрыто (внешне)

- Live-приёмка I02–I10 и реальные paid-прогоны — нет допуска/ключей/устройств.

## Повторная проверка #1093 · c7c904f4afef8f69c21ace7971241ee85b25a7db

В проверенном объёме новых P0/P1 и P3 не зарегистрировано. Открытые P2 и шаги воспроизведения см. [INTEGRATION_REQUIRED](INTEGRATION_REQUIRED.md).

- P2 Stars runtime — дублирование React key part-… для одинаковых строк roster. Требуется согласование владельца БД.
- P2 Work — наблюдение нестабильности в shard 6, work-plan-reuse.spec.ts:210. Локально Work pins прошёл. Исправление не заявлено.

Наблюдения для повторной проверки, см. TEST_EVIDENCE.md. Владельцу Stars API проверить разовый 400 при создании миссии (developer-stars-api.test.ts:84), владельцу Research проверить холодную загрузку ссылки с фокусом и импорт DOCX. При повторении 400 сохранить обезличенный код ошибки без заголовков.
