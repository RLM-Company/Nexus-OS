# OC4 Desktop — SCENARIOS

База: `main` `132e609d7c6c47b13097437e3b56fe2bb5187ed7`

## Срез 1 — executor-bridge (типизированный мост) + packaged acceptance

### Проверено unit- и suite-тестами (511/511)

1. **Descriptor/target**: замороженный локальный target с capability,
   credentials всегда `{}`; без ownerId — `TARGET_OWNER_REQUIRED`.
2. **Capability-карта**: все device-effect kinds из computer-policy отображены
   в свою среду (browser команды / DOM-ввод / files / downloads / native
   focus); наблюдения и work_* — без capability.
3. **Lease-классификация**: `NATIVE_INPUT_KINDS` = реальные точки
   enforcement; контрактный список `NATIVE_FOCUS_OPERATIONS` согласован через
   алиасы (click_at→browser_click_at и т.п.).
4. **Fail-closed**: неизвестный kind / пустой / >120 символов —
   `TARGET_OPERATION_INVALID`; foreign owner — `TARGET_OWNER_MISMATCH`;
   remote без capability — `TARGET_CAPABILITY_MISSING`.
5. **Checkpoint**: opaque ids, `credentials: {}`, `device_grants: []`.
6. **Session-интеграция**: 505 существующих тестов сессий/драйверов/engine
   проходят с включённой авторизацией каждого действия.

### Проверено стадиями packaged GUI acceptance (disposable Electron, fixture

planner — модель и оплата не участвуют)

7. **office-cycle**: создание DOCX в настоящей рабочей папке → engine
   readback → независимый ZIP/XML readback байт → адресная правка
   (inspect/preview/commit, версия + план-id) → независимая проверка
   отредактированной копии (новый текст, нетронутый текст, старый текст
   только в исходнике) → PR462 receipt (версия 1, count=steps, document,
   без содержимого документа).
8. **lease-handover**: второй агент после первого выполняет browser_fill
   (input_verified) → после завершения native lease свободен и очередь
   пуста.

### Метки среды

- unit/suite тесты — node:test, локально, без Electron.
- packaged acceptance — disposable Electron + loopback fixture, запуск
  `ci/gui-acceptance-live` (в CI); локально не выполнялся в этой сессии.
- Ноутбук владельца (настоящий установленный клиент с моделью) — **не
  запускался**; требуется назначенная живая приёмка.

## Следующие пункты очереди

- П.3: системный диалог, закрытый процесс, несколько окон — проверка
  покрытия в computer-driver/native транспорте.
- П.5: Windows lifecycle (reconnect/restart/центр результатов) — сверка
  покрытия и закрытие разрывов.
