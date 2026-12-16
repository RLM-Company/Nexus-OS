# D — Koscode и исполнительные среды

База C: a4d4f308870bc2cb9ef6185e3af43b6077310f2d. C targeted CI success; общий CI и независимое ревью остаются отдельными воротами. Не меняем main/VPS, не запускаем платные модели.

| Этап                       | Изменение / доказательство                                                                                                                                                             | Остаток                                                                                   |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| D01 Koscode и OCI          | Отмена между GET и результатом теперь блокирует успешный check; повтор PUT запрещён. Регрессия точного job ID. Общий CI содержит настоящий OCI и Git checkout, scoped Draft PR adapter | Живой scoped Draft PR через Koscode с реальным провайдером и независимым review           |
| D02 Windows                | Конкурирующие begin одного клиента не перезаписывают recovery receipt. Существующий Windows CI проверяет installer, upgrade/uninstall, packaged GUI; новые тесты включены              | Физический ПК, живой API, отзыв и восстановление разрешений                               |
| D03 STARS local / transfer | In-flight deduplication, отменённый результат неизменяем, native slot удерживается до settlement, явная uncertain не превращается в успех                                              | Действительно подключённый device bridge, долговечные receipts при рестарте               |
| D04 Cloud                  | Существующий операторский OCI sidecar проверяется отдельно; handoff store и isolated runner покрыты тестами. Remote desktop route честно unavailable                                   | Реальный remote runner, trust/identity, cancellation proof, transfer и cloud provisioning |

## Критерии

- Публиковать только проверенный digest и конкретный diff в draft PR, не на main; неопределённое состояние не повторять. Существующий операторский сценарий scripts/live-coscode-acceptance.mjs требует явного opt-in, настоящий model runtime, bound repository, проверяемые usage rows и отдельно одобренные hashes.
- Windows: consent, lease, identity, encrypted session recovery, cancellation, no automatic paid retry; никакого переноса credentials на иной origin. Повторный запуск на физическом Windows нужен.
- STARS: cancelled/uncertain нельзя заменить поздним success; две native операции не должны пересекаться после revoke. Отзыв не означает доказанную остановку внешней операции. Тестовый runner и настоящий OCI не являются cloud desktop.
- Remote environment сейчас отвечает REMOTE_NODE_NOT_CONFIGURED и TRUSTED_HANDOFF_ADAPTER_UNAVAILABLE. Нельзя включать кнопку исполнения без реального доверенного адаптера. Требуется отдельный интеграционный тест с двумя реальными исполнителями: остановка источника подтверждена, проверены hashes, целевой lease и разрешения, неизвестные внешние эффекты блокируются, секреты не переносятся.

Отдельный workflow D запускает API и transport suites; общий CI содержит реальный OCI. Изменение Windows запускает также существующий Windows desktop CI. Проверки на точном SHA ожидаются; все live gates открыты.
