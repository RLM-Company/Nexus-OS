# OC6 — Studio media: галерея и результаты

Ветка: `team/oc6-studio-media-20261206`. База: `90adb284a11a3930f2e5b9e7cef58971d04a36ba`.
HEAD: `ae5d91605c7882bb5c8bdfe833273010cf5c50d4`. Claim: `claims/OC6.md`.

## Законченный сценарий

Удаление реального файла результата из backing store (record в галерее остаётся).
Раньше галерея показывала «Превью недоступно», но продолжала предлагать
«Скачать PNG» и «Использовать как референс» — то есть действия с отсутствующим
файлом, которые могли отправить битый референс в затемнение.

Теперь: при ошибке загрузки превью галерея явно сообщает, что файл результата
недоступен, и отключает скачивание и использование как референс. Чистая функция
`galleryActionsAvailable` отделяет состояние метаданных от состояния файла;
она используется в UI и покрыта unit-тестами. E2E-сценарий обновлён: при 404
ассета проверяется недоступность действий, после read-only обновления действия
возвращаются.

## Законченный сценарий 2 — презентации

Revision diff табличных визуалов был lossy: ячейки склеивались через `|` и
переводы строк, поэтому правка `["a","b|c"]` → `["a|b","c"]` выглядела как
"без изменений". Теперь описание табличного visual — lossless JSON; адресная
правка ячейки всегда видна в сравнении версий. Тест в `revision-diff.test.ts`.
Unit: presentations 26 passed.

## Изменённые файлы

- `apps/web/src/app/presentations/revision-diff.ts`
- `apps/web/src/app/presentations/revision-diff.test.ts`
- gallery files (см. выше)

- `apps/web/src/app/media-generation/image-gallery.tsx`
- `apps/web/src/app/media-generation/image-gallery.module.css`
- `apps/web/src/app/media-generation/gallery-actions.ts` (новый)
- `apps/web/src/app/media-generation/gallery-actions.test.ts` (новый)
- `apps/web/e2e/image-gallery.spec.ts`
- `docs/team/operation-2026-12-06/claims/OC6.md`

## Проверки

```sh
pnpm --filter @cosmora/web exec tsc --noEmit          # 0
pnpm --filter @cosmora/web exec vitest run src/app/media-generation  # 13 passed
node scripts/check-secrets.mjs                        # PASS
git diff --check                                      # PASS
```

API baseline до изменений: `media-api`, `media-gallery`,
`media-durable-lifecycle` — 26 passed.

## Внешний блокер (был во время сеанса)

Локальный диск C: был заполнен полностью (0 байт свободно). Из-за ENOSPC
production-сборка Next для Playwright прервалась и e2e `image-gallery.spec.ts`
на хосте не выполнен. После очистки только старых temp-файлов (>3 дней) появилось
~196 MiB; повторный запуск e2e и полный gate — следующий шаг. Чужие данные,
кэши и настройки не трогались.

## Что не сделано в этом сеансе

Презентации, video route и фикстурная/настоящая генерация не изменились —
это следующие шаги по заданию. Ни один из них не закрыт этим срезом.
