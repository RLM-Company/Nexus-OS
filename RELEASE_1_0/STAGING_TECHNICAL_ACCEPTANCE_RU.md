# DROP 5 — комплексная техническая приёмка

Первый срез: строгая сверка CI-свидетельств, не допуск к бете. Родитель Integrations 2.0
`150e6db5deb2a7f7495fc4edbfa7e27040a6d68c`: targeted 49084171056 и identity
49084174789 прошли; полная приёмка этого SHA остаётся отдельной. Результаты не
переносятся автоматически на новый SHA.

## Сверка точного кандидата

Утилита `deploy/release/staging-technical-acceptance.mjs` принимает ограниченный
JSON-снимок GitHub Actions и независимо сохранённый SHA256 его точных байтов.
Формат: `{"format":"kosmora.staging-ci-snapshot.v1","commit":"<sha>","workflows":[]}`.
Каждая запись workflows содержит raw REST run в поле run, массив raw REST jobs
в jobs и total_count. Нужны четыре известных workflow этого репозитория:
CI, API identity boundary, Integrations v2 draft compiler, Release rehearsal
evidence. Для каждого собрать последний attempt с обязательными jobs. Снимок
получать через авторизованный read-only GitHub CLI/API вне production; run
`GET /repos/RLM-Company/Nexus-OS/actions/runs/{run_id}`, jobs
`GET /repos/RLM-Company/Nexus-OS/actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100`.
Неполная страница, смешанные SHA или attempts, пропущенная либо неуспешная
обязательная job блокируют положительный результат. Отдельно сверить в GitHub,
что не появился новый attempt после фиксации снимка. Не записывать auth headers
или логи в снимок. Digest передавать через отдельный доверенный канал.

```sh
node deploy/release/staging-technical-acceptance.mjs snapshot.json CANDIDATE_SHA SNAPSHOT_SHA256
```

Код 0 означает только формальную полноту четырёх проверок в снимке; 2 —
неполный/незелёный набор; 1 — невалидный ввод. Утилита не проверяет достоверность
самого источника, не обращается к сети, не включает сервисы и не развёртывает
продукт. Результат никогда не является авторизацией deployment или беты.

## Ещё обязательны

- Единый согласованный SHA с дизайн-веткой; миграции и независимое ревью.
- J/K/M, Windows, OCI и двухверсионная приёмка на точном финальном SHA.
- Отдельный staging, действующие stop/backup/restore, два тестовых аккаунта.
- Реальные проверки согласованных функций и лимитов, физический клиент.
- Отдельное решение владельца о допуске к закрытой бете.

До получения доступа к изолированному staging не считать DROP 5 закрытым.
Синтетические проверки не подтверждают внешние сервисы, биллинг и production.
