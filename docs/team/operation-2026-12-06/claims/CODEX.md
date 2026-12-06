# CODEX: эксплуатация и интеграционная приёмка

База этой поставки: `6e0b9255039b0dc0df55b1def3e871ae7021faf6`.
Ветка: `ops/recovery-acceptance-20261206`.

Область: изолированное восстановление snapshot, совместимость rollback image,
сбой/перезапуск и ограниченная read-нагрузка; операционные инструменты и приёмка.
Файлы этой поставки: deploy/alpha/restore-rehearsal.mjs, профильный тест/runbook
и документация доказательств. Продуктовый runtime, схемы БД и интерфейс не меняются.

Реализация чата/очереди принадлежит OC1. Наблюдение искусственно несогласованного
queued-состояния передано в shared-requests/CODEX-OC1-inconsistent-queued-placeholder.md;
обход existing-assistant guard не добавлялся.
