# Критерии приёмки

- Совместимость: v1 и v2 открываются и сохраняются без тихой потери данных; ограниченные операции изменяют только выбранный файл/сущность; stale base отклоняется.
- Генерация: точный контракт, не заглушка, no external scripts/network/native rights, проверка бюджета/approval/critic, явный запуск; legacy preset mode остаётся.
- Редактор: видимое дерево, сцены, свойства, исходники, версии, undo/redo, export/import, черновик и восстановление; без демонстрационных кнопок в production.
- 2D: playable runtime, restart/stop, keyboard/pointer/touch, диагностика, обработка исключений, тайм-аут, stale event rejection, CSP/network test, bounded worker traffic.
- 3D: реальный playable smoke scenario с управлением/сценой и ограниченной коллизией; отдельное тестирование GPU/fallback. Просмотр OBJ сам по себе не проходит критерий.
- Ресурсы: ограниченные типы/размеры, path guards, проверка magic bytes, импорт через существующие owner-scoped API; никакой новой платной генерации без согласия.
- Агент: pinned snapshot, diff, user apply, no silent replacement or endless loops, provider limits respected.
- Архив: воспроизводимое восстановление исходников; offline preview для поддерживаемого runtime, честные ограничения хостинга и нативного экспорта.
- Приёмка: typecheck/lint/format, targeted unit/API/browser, regression of Sites, Games and Canvas, independent review, separate live provider acceptance. No main merge on unresolved blockers.
