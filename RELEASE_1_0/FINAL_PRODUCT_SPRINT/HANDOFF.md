# HANDOFF — final product sprint

## Приёмка продукта · 20 декабря 2026

[Draft PR #1093](https://github.com/RLM-Company/Nexus-OS/pull/1093) · final/product-completion-1.0 · база #1092 62f288ca43a2851232cd48cd34861e3eab9a4844.
Входной SHA c7c904f4afef8f69c21ace7971241ee85b25a7db проверен по [CI 50589475865](https://github.com/RLM-Company/Nexus-OS/actions/runs/50589475865). От базы до этого SHA 28 коммитов и 40 файлов (+1639/−27).

### Что передаём

- A Stars — PASS synthetic. Создание по описанию, проверка стиля, инструкции при делегировании, карта на 100 агентов, пробуждение, восстановление встречи, синтетическая команда из пяти агентов.
- B–H и J — PASS по ранее зафиксированным фикстурам в STATUS.md. I видео — PARTIAL, проверена сохранность storyboard. K — PARTIAL, покрыты reconnect и передача текста исследования через Canvas в презентацию вручную. Автоматический перенос не заявлен.
- В этом коммите изменены apps/web/e2e/research-canvas.spec.ts и шесть документов в RELEASE_1_0/FINAL_PRODUCT_SPRINT — STATUS.md, BACKLOG.md, DEFECTS.md, TEST_EVIDENCE.md, INTEGRATION_REQUIRED.md и HANDOFF.md. Продуктовые контракты сохранены.
- Windows — 97/97 core, 101/101 API для stars-*.test.ts, 1/1 Chromium на 100 агентов. Команды, дополнительные браузерные прогоны и ограничения см. в [TEST_EVIDENCE.md](TEST_EVIDENCE.md).

### Интегратору

1. Получить точный SHA через команду ниже. Сверить с локальным HEAD, последним коммитом PR и headSha полного CI. Ссылку на итоговый запуск брать из вывода. При несовпадении остановить передачу. Старые успешные запуски не засчитывать.
2. Проверить diff от входного SHA и [два P2](INTEGRATION_REQUIRED.md) по ключам Stars и нестабильности Work. Новых P0, P1 и P3 в этом объёме не подтверждено.
3. Сохранить Draft и blocked в harness. Для I02–I10 нужны провайдер с ключами, два тестовых аккаунта, Windows с микрофоном, staging/VPS и разрешение на живые проверки. Независимое ревью и разрешение владельца на merge и выкладку обязательны. В публичный выпуск пока не передавать.

```powershell
$sha = gh pr view 1093 --json headRefOid --jq .headRefOid
if ((git rev-parse HEAD) -ne $sha) { throw "HEAD differs from PR" }
gh run list --commit $sha --json headSha,name,status,conclusion,url
gh pr checks 1093
```
