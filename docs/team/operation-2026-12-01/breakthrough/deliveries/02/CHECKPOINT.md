# №2 · Длинные поручения Kosmora

- BASE_SHA: `e721dde7be1dac0fef6c26cad38694a81725538d` из #723.
- HEAD_SHA: head Draft PR ветки `breakthrough/02-chat-20261201` с этим чекпойнтом.
- Вход: явное действие «Сравнить поставщиков в Koswork» под сообщением обычного чата.
- Предпросмотр показывает сохранённое сообщение, ссылку на исходный ответ форка, выбранные JSON с SHA-256, файлы и инструкции выбранной версии материалов. Клиент проверяет хеш текста, принимаемого действующим API. Контракт POST и восстановление прежней версии запроса оставлены на действующем маршруте.
- Проверка: `pnpm --filter @cosmora/contracts build`, `pnpm --filter @cosmora/web build`, затем `KOSMORA_E2E_PRODUCTION=1 KOSMORA_E2E_CHROMIUM_EXECUTABLE=/path/to/chromium pnpm --filter @cosmora/web exec playwright test -c playwright.acceptance.config.ts chat-branches.spec.ts --grep 'preserves a dated Research'` — 1/1. Тот же Work ID после потери подтверждения и reload, совпадение обоих входных хешей и хеша снимка Research, повторное открытие и скачивание CSV, принятие и возврат к источнику.
- Стык №1 и №3: `CreateSupplierWorkHandoff` принимает `chat_id`, `message_id`, индексы JSON и `materials_version`. Для передачи DOCX/XLSX и PDF из ZIP как версионированных входов нужен подтверждённый серверный контракт immutable source references, нормализованного снапшота и ошибок отзыва. Существующий браузерный сценарий `records why indexed office and PDF evidence cannot start direct BIZ-013 from chat` воспроизводит ограничение. Память чата не передаётся, принятые правила и память проекта выбирает сервер.
- Точка продолжения: показать принятый Work и стадии по исходной ссылке Kosmora, затем пройти уточнение и обрыв сети.
