# Checkpoint · 07 Studio

Первый пакет [#730](https://github.com/RLM-Company/Nexus-OS/pull/730) включён в кандидат [#723](https://github.com/RLM-Company/Nexus-OS/pull/723). Исходный срез, матрица возможностей, контракт сборки, активация и откат описаны в [DELIVERY_RU.md](DELIVERY_RU.md).

## Продолжение · звук и восстановление сборки

`BASE_SHA=b8248e6a6e4cf82b6238421a2469f82ca63e4c07`. Ветка `closure/07-studio-audio-recovery-20261201` от уже интегрированной поставки. Точный HEAD_SHA и результаты этого среза публикуются в его Draft PR.

- В Studio явно выбранный клип, исчезнувший из истории, нельзя заменить автоматически. Сборка ждёт нового выбора. При потере ответа история открывает именно результат запроса, даже если пользователь до этого смотрел старую сборку. Кнопка отменяет активную задачу и видна независимо от выбранной версии результата.
- Сборщик сверяет выходные дорожки после remux. Поддерживаемые H.264/YUV420p и AAC сверяются по параметрам воспроизведения. Новых схем, wire-контрактов и настроек нет. При неверном пути к бинарникам capability остаётся выключенным. Откат — отменить коммит продолжения либо отключить опциональную сборку прежней настройкой.
- Реальные FFmpeg и FFprobe проверяют порядок трёх видео и звуковых фрагментов через штатный API. Синтетические клипы — красный 330 Гц, зелёный 550 Гц и синий 880 Гц. Результат скачивается и сверяется по SHA-256. Проверка отменяет уже исполняющуюся задачу и потом собирает сохранённые клипы без новых запросов к провайдерам.
- Контрольный браузерный тест на старой сборке воспроизвёл подстановку другого клипа и упал на проверке пустого выбора. Поставленный тест также проверяет открытие результата после потерянного POST и повторное скачивание после reload.
- Живой доступ к провайдерам по-прежнему ожидает разрешённого стенда или тестового проекта. Следующий шаг при доступе — сценарий генерации и маски на OpenAI, затем раздельные речевой, SFX/Music и видеомаршруты с точными job ID и результатами. До этого для продуктовой приёмки используются синтетические исходники и реальные локальные бинарники.

```sh
pnpm --filter @cosmora/api exec vitest run test/studio-creative.test.ts test/media-api.test.ts test/media-durable-lifecycle.test.ts test/media-routes.test.ts test/media-acceptance-integration.test.ts test/presentation-work.test.ts test/presentation-history.test.ts test/presentations.test.ts
pnpm --filter @cosmora/api typecheck
pnpm --filter @cosmora/web typecheck
KOSMORA_E2E_PRODUCTION=1 pnpm --filter @cosmora/web exec playwright test e2e/studio-creative-media.spec.ts e2e/media-job-recovery.spec.ts e2e/presentation-work.spec.ts e2e/presentation-history.spec.ts e2e/presentation-visuals.spec.ts e2e/presentation-editing.spec.ts
```
