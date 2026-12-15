# Kosmora 1.0 · проверка кандидата #1079

**15 декабря 2026 · решение по выпуску — NO-GO.** Переход к независимому ревью возможен. Изолированный постоянный стенд, физический Windows-клиент и реальные поставщики услуг остаются за пределами подтверждённой приёмки. Первая группа не приглашалась. Production, пользовательские данные и платежи не менялись.

## Состав и история

[PR #1079](https://github.com/RLM-Company/Nexus-OS/pull/1079) · integration/kosmora-1.0-unified-review · `bfb276618ff72f3cdfcc8cc6a95b48e20b64bc94`. Относительно main `cafda1e63ada5bf2acc312aae53b6641b08a6928` кандидат впереди на 816 коммитов, отставание 0. Разница в 750 файлах, +85 417 / −4 444 строки. Отчёт помещён в отдельную ветку для сохранения проверенного SHA. В main изменения не вносились, PR не закрывались, ветки сохранены.

| Включено в историю | Вершина |
|---|---|
| #1075 K15 | 932569ce5943a939c81cbd90f5c604c80aecac6d |
| #1076 Communication Engine | 01177b44578f4382b60d02e05edaab6e0eb72181 |
| #1077 Design XXVIII | 7ec257957d0033c26d9188126ab0e46dd34bf6e2 |
| #1078 Настройки общения и Stars | 2e3989cda5e03b7c6ecd48b614d4bd5b0037e988 |

[Реестр 408 открытых PR](PR.csv) и [снимок веток](../UNIFIED_BRANCH_AUDIT.csv). 197 вершин уже входят в main, 81 дополнительная в кандидате, включая его самого. Для остальных проведено пробное слияние через git merge-tree. 21 даёт идентичное дерево, 102 имеют конфликты прямого слияния. Из них #1050, #1048, #1046, #1027, #1023, #1018 разбирались при [сведении K15](../K15_CONSOLIDATION_RU.md). Исторический конфликт сам по себе не указывает на потерю функции. Сохранять текущие реализации до подтверждения эквивалентности.

Семь бесконфликтных диффов отложены. #423 содержит прежние workflow VPS. #323 добавляет прототипы. #301 ссылается на октябрьскую альфу. #264 предлагает отдельный архитектурный документ. #255, #251 и #249 проверяют двойную отправку, обрыв потока и отказ хранилища через старую разметку «Сообщение Cosmora». QA стоит перенести недостающее покрытие на текущие фикстуры. В CSV DiffFiles, TestPaths и ManifestPaths измеряют затронутые пути от общего предка с базой PR. Это не оценка достаточности тестов и транзитивных зависимостей.

## Продуктовая приёмка

| Модуль | Статус | Автоматизация и область проверки | Осталось |
|---|---|---|---|
| Chat | PARTIAL | Ввод, поиск, память, история, вложения | Реальные SSE, отмена и сверка usage |
| Stars | PARTIAL | Схема, миграции, карта, навигация, восстановление | Живая миссия и границы двух аккаунтов |
| Studio Sites | PARTIAL | Бриф, переходы редактора, черновик | Сборка и согласованная публикация |
| Studio Games | PARTIAL | Черновик и повторное открытие редактора | Нативный запуск на целевой машине |
| Documents | PARTIAL | Office acceptance, разбор пакетов, экспорт | Проверка в целевом клиенте |
| Tables | PARTIAL | Браузерные сценарии, CSV и лист XLSX | Обратный импорт и формулы на большой книге |
| Deep Search | PARTIAL | Отчёты, маршруты, синтетическая нагрузка | Сверить реальные источники и цитаты |
| Images | PARTIAL | Потеря ответа и перезагрузка через HTTP на адаптере | Генерация и контроль одного списания |
| Media | PARTIAL | Локальные контракты и ошибки | Реальный файл от провайдера, воспроизведение |
| Work | PARTIAL | Браузер, очередь, тестовые артефакты | Скачать и проверить результат живой задачи |
| Koscode | PARTIAL | OCI, Git diff, тесты, восстановление с тестовой интеграцией | Один одобренный Draft PR в выделенном репозитории |
| Integrations | PARTIAL | Компилятор, возврат OAuth, ограничения доступа | Реальный отзыв и повторный вход |
| Admin | PARTIAL | Identity, экономика, подготовка запуска | Платёжный sandbox, роли, операторская репетиция |

## Дефекты

- P1. Проверка синтетической базы могла завершаться с SQLITE_BUSY между проверками целостности. Читатель теперь работает в одной транзакции и ждёт освобождения блокировки до 5 секунд. Тест удерживает эксклюзивную блокировку другим потоком и отдельно подтверждает отказ при наличии расходов.

- P0. Подтверждённых случаев потери данных в этих прогонах нет. Рабочие данные не переносились.
- P1. Исправлены повторяющиеся ключи React в документах, потеря экрана OAuth, закрытие настроек при выборе из портала и ранний ввод в Studio до определения области хранения. Черновики разделены по владельцу, проекту и режиму в памяти страницы.
- P1. Браузерные проверки разделены на шесть групп и дополнительный обязательный набор. Исправлены пропуск схемы Stars в фильтре веток и перехват списка чатов фикстурой Studio. При установке Chromium на временных машинах GitHub устранена зависимость от стороннего APT-репозитория, возвращавшего HTTP 403. Проверка подписей сохранена.
- P2. Исправлены выход из Stars, восстановление фокуса, доступные имена и стрелка Studio. На мобильных снимках интеграций de7e1f8c и на совпадающем снимке инструментов bfb27661 видны обрезанный край заголовка и перекрытие текста нижней панелью. Повторить в окне 320 и 390 px с прокруткой, проверить доступность последнего элемента. Визуальное исправление не подтверждено.
- P3. Ритм подписей и сетка карты перечислены в [долге дизайна](../../design-handoff/DESIGN_DEBT.md).

## Критерии и передача

A и B — PARTIAL. Все 13 направлений сведены в кандидате, остаются проверка реальных сценариев, сверка исторических поставок и merge. C — PASS для обязательной офлайн-автоматизации. D — PARTIAL до независимой проверки прав и миграций. E — PARTIAL до выделенного стенда и проверки клиента. F — семь файлов дизайн-системы подготовлены, визуальная приёмка открыта. G — [единая точка входа](../../design-handoff/DESIGN_INTEGRATION_GUIDE.md) готова.

1. Независимый ревьюер проверяет интеграцию, безопасность, миграции 0136–0138 и основные экраны. При изменении SHA повторить полный CI.
2. DevOps выделяет изолированный стенд и две тестовые учётные записи. До обновления остановить запись на стенде, зафиксировать хеши образа, базы и файлов, хранить ключи отдельно. Восстановить копию в отдельный том, сверить манифест, права, чтение файлов, рестарт, Emergency Stop и откат пары образ–данные по [руководству](../M_DEPLOYMENT.md). Сохранить источник.
3. Владелец согласует среду, тестовый репозиторий, допуск внешних вызовов и выпуск. QA проверяет физический клиент, живые интеграции и учёт. Публичный выпуск и допуск первой группы требуют отдельного решения.
4. Дизайнер фиксирует исходные состояния на 390, 768 и 1440 px, обе темы, клавиатуру и reduced motion. Порядок работы — токены, компоненты, оболочка, экраны режимов. После каждого изменения повторить те же сценарии.

## Автоматизация

Профиль v2 — 11/11 на одном SHA. [Снимок](snapshot.json) · [Результат](assessment.json). SHA-256 снимка f720b1db17d1d42b684d2efa3d82e804f96821e8290ed88bdc77f299a12cec48. Для воспроизведения из корня кандидата при наличии снимка в текущем каталоге выполнить

```sh
node deploy/release/staging-technical-acceptance.mjs snapshot.json bfb276618ff72f3cdfcc8cc6a95b48e20b64bc94 f720b1db17d1d42b684d2efa3d82e804f96821e8290ed88bdc77f299a12cec48
```

Локально node --test deploy/release/test/*.test.mjs — 83/83. В таблице числа по итоговым строкам тестовых движков. Отдельные наборы пересекаются. Фильтры целевых запусков исключают тесты, которые в таблице учтены как пропущенные. Две условные браузерные проверки выполняются отдельно в Code sandbox и Image HTTP. Повторяющиеся push и PR не суммируются. Условные workflow без запуска — 20.

| Прогон | Всего | PASS | FAIL | Пропущено |
| --- | --- | --- | --- | --- |
| [Verify monorepo · Vitest и Node](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829516) | 4494 | 4482 | 0 | 12 |
| [Playwright, 6 групп](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829516) | 736 | 734 | 0 | 2 |
| [Issues, compaction, memory](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829516) | 13 | 13 | 0 | 0 |
| [Code sandbox, включая UI](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829516) | 134 | 9 | 0 | 125 |
| [Image HTTP recovery](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829516) | 1 | 1 | 0 | 0 |
| [API identity boundary](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829387) | 10 | 10 | 0 | 0 |
| [Integrations v2 и Stars](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815507) | 289 | 72 | 0 | 217 |
| [Две сборки, откат и браузер](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829666) | 13 | 13 | 0 | 0 |
| [J, производительность](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815911) | 237 | 237 | 0 | 0 |
| [K, экономика](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815616) | 115 | 115 | 0 | 0 |
| [M, подготовка развёртывания](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815688) | 40 | 40 | 0 | 0 |
| [Перенос OCI, наборы Node](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815468) | 11 | 11 | 0 | 0 |
| [Восстановление](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815433) | 19 | 19 | 0 | 0 |
| [Инвентаризация подключений](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815419) | 21 | 21 | 0 | 0 |
| [Windows, Node](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829475) | 584 | 570 | 0 | 14 |
| [Documents v2 Office](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829470) | 1 | 1 | 0 | 0 |
| [P01–P08](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829422) | 70 | 70 | 0 | 0 |
| [Диалоги](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829474) | 130 | 130 | 0 | 0 |
| [Валидатор](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815478) | 22 | 22 | 0 | 0 |

| Запуск | Событие | Итог |
| --- | --- | --- |
| [Release rehearsal evidence](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829666) | pull_request | success |
| [Dialogue communication checks](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829474) | pull_request | success |
| [Documents v2 Office acceptance](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829470) | pull_request | success |
| [P01-P08 prelaunch preparation](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829422) | pull_request | success |
| [API identity boundary](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829387) | pull_request | success |
| [Windows desktop](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829475) | pull_request | success |
| [CI](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829516) | pull_request | success |
| [Dialogue communication checks](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815483) | push | success |
| [K economics checks](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815616) | push | success |
| [Integrations v2 draft compiler](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815507) | push | success |
| [Complete offline evidence validator](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815478) | push | success |
| [M offline deployment inputs](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815688) | push | success |
| [Staging recovery and incident rehearsal](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815433) | push | success |
| [J performance baseline](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815911) | push | success |
| [Staging portable image delivery](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815468) | push | success |
| [Staging integration inventory](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815419) | push | success |
| [P01-P08 prelaunch preparation](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815400) | push | success |

## Инфраструктура

- [Перенос](transport.json) на второй runner и [восстановление](restore.json) на третий. Синтетические данные, изолированная сеть, API, web, proxy и повторный запуск. В двух таблицах учёта 0 записей. Живые вызовы не включались.
- OCI image ID sha256:a6c8f64694cfb508dad4f6fb7e0b283b231620d289e957190b040f2099b6a22f. Квитанция 561cbc94fb54c089222d986d14eea3767a85bf846c6cbd47ce4f7de206ab034f. Манифест восстановления adb5316756984de60d1496fd8d880e7f184c843b4083ea5e3981c1f1aff3df57.
- Kosmora-Setup-0.29.0-x64.exe, 133670055 байт. SHA-256 скачанного EXE совпал с логом сборки — c117d99c0aa2a7bb079ad6d911f7c42ae12e7c1abe4aaba7aeff7e1d7d669ea7. Подпись отсутствует, версия 0.29.0 требует согласования перед выпуском. Live smoke выключен.
- Добавлены миграции 0117–0138. Обновление копии от e721dde7be1dac0fef6c26cad38694a81725538d и возврат совместимой копии прошли. Три SQLite-файла проверены в read-only, integrity_check ok и 0 нарушений внешних ключей. Новые таблицы 0136–0138 присутствуют после обновления.
- [Манифест](rehearsal.sha256) проверен локально, SHA-256 списка b2e36e67a910cca9309f43b98916d49b06bede12d846bfb295ac416a9507301c. Проверено 57/57 записей. Извлечён непустой XML трёх DOCX и листов трёх XLSX, проверены строки CSV, состав двух ZIP и границы шести PDF. Полная визуальная вычитка файлов не проводилась.
- Ниже хеши ZIP по метаданным GitHub. Срок хранения артефактов ограничен.

| Артефакт | Байты | SHA-256 ZIP |
| --- | --- | --- |
| [kosmora-product-restore-evidence-49628815468-1](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815468/artifacts/16923605051) | 1867 | c348c28c1b903b825563186e8628dcb29f74eacb792520aad475beff2df779fa |
| [kosmora-product-recovery-49628815468-1](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815468/artifacts/16922368241) | 91154 | 1ae934ac90c1fef8d7d4ff28a755b310de227ad78e25ed9e1ce98d4558c2b38c |
| [kosmora-transport-evidence-49628815468-1](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815468/artifacts/16922323175) | 1653 | 92e1cbfde249c0e4cb0600a2e3dfccce98ca770ce4c61cf86374f822b3ec3e49 |
| [kosmora-portable-49628815468-1](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815468/artifacts/16921093663) | 766867211 | 9492e82eff05e959003fc29cc96a8c54d2403fc77797d1b497833ee82936646c |
| [kosmora-windows-gui-acceptance](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829475/artifacts/16921598000) | 1610 | 0f179ae93b44bb087e59c213c30e894148739652fbe1fa3d5039ef7b5d8e50b2 |
| [kosmora-windows-x64](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829475/artifacts/16921542961) | 133670261 | f654a42a34aa76647c946cc9a7bf44140f5a7ef80787b25a8780e5108950054b |
| [kosmora-release-evidence-bfb276618ff72f3cdfcc8cc6a95b48e20b64bc94](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628829666/artifacts/16923046036) | 804523 | 28dad44c28fd29207d3f31fd65e0dbb6b1dfb690c581b5ebd5fae2db6a828ba3 |
| [kosmora-j-performance-49628815911](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815911/artifacts/16923040148) | 1978 | f5077faaa5b0ab8bbb86538b639f4f4f6dd8440c9f8ef15a531baa99a112dbd5 |
| [recovery-monitor-evidence-49628815433-1](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815433/artifacts/16922500512) | 1152 | 0ad819fb3501559f36ae48b754d10bb0dba5bb76075af97025741be65975086a |
| [kosmora-synthetic-continuity-49628815433-1](https://github.com/RLM-Company/Nexus-OS/actions/runs/49628815433/artifacts/16921303749) | 1983 | 2ea119447b7fbe10e896e5eeb849860fab083f643f7e85de24eb0eb839ccd4e0 |
