# Research и быстрый поиск · 2 декабря

BASE_SHA `1635b3370f6688b55663c78ccb97b02d0e69072d` ([#739](https://github.com/RLM-Company/Nexus-OS/pull/739)); `main` `1e0cea3df2140884700421a25f4a787d78b93d03`; опора [#741](https://github.com/RLM-Company/Nexus-OS/pull/741) `ac3d361f002860300b9c47edb8f4c3af7211f0a6`. Ветка `depth/06-research-evidence-20261202`. HEAD_SHA указан в Draft PR.

## Сравнение утверждений

На базовом Orion отсутствовала строка, которая связывала выводы до и после проверки с двумя цитатами. Регрессия Playwright на базе завершилась `element(s) not found` для прежней ссылки `S1:E1`. После исправления сравнение содержит оба вывода и ссылки на точные сохранённые выдержки. Неоднозначные совпадения позиций не связываются автоматически. Изменение текста страницы и изменение вывода показаны отдельными строками. Вывод без прежней опоры помечен отдельно, сохранённый спор указан явно. Старый отчёт и прямой переход к цитате после reload проверены.

- Production build web прошёл. `KOSMORA_E2E_PRODUCTION=1 KOSMORA_E2E_CHROMIUM_EXECUTABLE=/tmp/chromium pnpm --filter @cosmora/web exec playwright test -c playwright.acceptance.config.ts research-breakthrough.spec.ts research-canvas.spec.ts` — 13/13. Первый повтор выявил дублирующий список новых выводов; исправление прошло оба набора.
- Локальные Markdown Orion SHA-256 `691d197f8e5eddbac2c5409e92708ebdffb4ba0afe7dfee8bd9375f4c08b49ff` до и `2853ac40a9de705b24c45beddd051b4e15133baeaca7d8de1c22d04731017fdb` после. Данные и транспорт синтетические.
- Следом проверить переиспользование сохранённых выдержек при уточнении, получение конкретной версии и проверку Work. Для публичного поиска и живой модели нужны разрешённый адаптер, маршрут и SHA стенда от №1.
