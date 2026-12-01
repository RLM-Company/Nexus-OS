# №3 · Koswork, документы и приёмка

База прогона — `c4b835f5964d19b3b2281923ed7aa2c9e45f76c6` из [#723](https://github.com/RLM-Company/Nexus-OS/pull/723). Ветка — `closure/03-koswork-20261201`.

## Первый локальный срез

Путь пользователя — сообщение Kosmora → выбор вложений и проекта → принятие снимка материалов → задача BIZ‑013 → проверка и скачивание. На существующих HTTP-маршрутах проверены SHA‑256 выбранного JSON, отклонение неверной версии материалов, повтор с тем же ID, выдача результата через Work, отказ для чужого источника и сверка сохранённого файла с опубликованной версией.

- `pnpm --filter @cosmora/api exec vitest run --maxWorkers=2 test/supplier-work-handoff.test.ts test/manager-work.test.ts test/document-answer-checkpoints.test.ts test/document-answer-http.test.ts test/shared-work-dag-access.test.ts test/automation-scheduler.test.ts test/merged-scheduler.test.ts test/scheduled-dispatch-api.test.ts test/project-correction-rules-api.test.ts test/developer-api.test.ts test/stars-delegation-api.test.ts test/document-workspace-api.test.ts test/document-workspace-docx-cell.test.ts` — 138/138, 13 файлов. Пакетный тест: 676 029 байт, 512 PDF-страниц, 514 фрагментов, 42 партии, один повторный вызов после перезапуска. Транспорт модели в этом тесте — фикстура.
- `node --test desktop/windows/test/office-independent-readback.test.cjs desktop/windows/test/office-edit-work-cycle.test.cjs desktop/windows/test/office-edit-compatibility.test.cjs` — 20/20. Проверены независимое чтение DOCX/XLSX/PPTX, ведущие нули, Unicode и сохранение исходных частей Office. Это локальные проверки движка.
- Первый запуск Playwright остановился на системном Chromium и HTTP 403 с CDN. Повтор на локальном Chromium прошёл: 7/7 в браузере на тестовом стенде с фикстурой модели.

## Открытые проверки

- Согласование снимка и исходной ссылки с №2, общего прогона и границы доступа с №1 запрошено в [#723](https://github.com/RLM-Company/Nexus-OS/pull/723#issuecomment-7315731806).
- У существующей сдачи Manager Work доступ по владельцу. Тест членства WorkDAG подтверждает другую поверхность. Нужна отдельная проверка открытия, скачивания и принятия BIZ‑013 приглашённым участником.
- Передача из чата принимает JSON. Совместный выход из Office и PDF/ZIP, обязательные условия, повреждённый архив и их связь с принимаемой версией остаются открыты.
- Тесты расписания, developer API и Stars выполнены отдельно. Эквивалентность одной поставки через эти поверхности пока не доказана.
