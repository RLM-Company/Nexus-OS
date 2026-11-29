# DELIVERY — 09_HARNESS (память, Skills, большие файлы)

База: main `132e609d7c6c47b13097437e3b56fe2bb5187ed7`.
HEAD: см. последний коммит ветки `completion/memory-skills-files-20261128`.
Поставка: `docs/team/local-completion-2026-11-28/deliveries/09_HARNESS/`.

## Воспроизводимая приёмка (фактический прогон)

```
node --preserve-symlinks --preserve-symlinks-main --disable-warning=MODULE_TYPELESS_PACKAGE_JSON \
  scripts/harness09-acceptance.mjs
→ 09_HARNESS ACCEPTANCE PASS — 40 assertions, exit 0
```

Примечание: требует предварительно собранных `packages/*/dist` (turbo build);
модули импортируются из dist, потому что `--experimental-strip-types` не
разбирает TS parameter properties в исходниках. Журнал: `harness09-journal.json`.

## Четыре направления приёмки (все прошли)

1. **Долговременная работа**: два владельца; решение v1→v2 (CAS, конфликт
   версий виден, v1 датированная история); constraint выживает в tight
   budget; чатная/проектная/личная память не смешиваются; forget удаляет
   запись+версии+index chunks; исключённый источник не возвращается recall;
   сжатие длинной истории (verified-extract) сохраняет решение точной цитатой
   с SHA-256 provenance; restart через JSON round-trip; продолжение через
   другой чат.
2. **Skills**: компиляция специализации → инертный draft → принятие →
   применение на новом входе (явные критерии выполнены) → правка (v2) →
   rollback (v3 = v1) → отключение (иной корректный результат) → старые
   версии доступны.
3. **Большие файлы**: контрольные факты Q1=200/Q2=150 в чанках; deep run с
   mock-моделью и `validateDocumentAnswer` (дословная цитата обязана быть в
   точном чанке); отмена → durable cancelled; retry → lineage replay
   (`reused_chunks > 0`, verified партии по `input_hash`); полный coverage
   (`analyzed + failed === total`); изменённый файл → новый run с
   `reused_chunks === 0` (старый checkpoint не применяется); исключение
   файла → `SOURCE_EXCLUDED` (409) ДО вызова модели; два владельца.
4. **Честные границы**: mock-модель вместо живого провайдера; truth сверх
   дословной цитаты не проверяется; live HTTP wiring, semantic ranker,
   Drive upload — not checked (перечислено в журнале).

## Production-точки подключения

- Гейт исключений: `DocumentAnswerService.ask(..., excludedFileIds)` —
  отклоняет исключённые файлы до любого извлечения; проводка в маршрутах.
- Scope-aware отбор: `selectContextBundle()` в прямом и фоновом chat path
  (существующее, волна 2026-11-27).
- Специализации: `POST /api/v1/owner-skills/specializations/compile` —
  инертная компиляция в SkillDraft; сохранение через существующий
  версионированный `OwnerSkillStore` (не новый движок).

## Проверки

- `eslint` по всем изменённым файлам — 0
- `tsc --noEmit` contracts/db/api — 0
- `prettier --check .` — 0
- Приёмка — `ACCEPTANCE PASS — 40 assertions`, exit 0
- Vitest локально недоступен (sandbox EPERM); CI прогоняет тесты на точном SHA.
