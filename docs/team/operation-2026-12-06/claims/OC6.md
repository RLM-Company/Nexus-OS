# Claim — OC6 / Studio media

Исполнитель: OC6 (Studio: изображения, галерея, презентации, видео).
Ветка: `team/oc6-studio-media-20261206`, база `90adb284a11a3930f2e5b9e7cef58971d04a36ba`.
Область по заданию: `apps/api/src/media/`, `apps/web/src/app/media-generation/`,
презентации и профильные маршруты.

## Файлы в работе

- `apps/web/src/app/media-generation/image-gallery.tsx`
- `apps/web/src/app/media-generation/image-gallery.module.css`
- `apps/web/e2e/image-gallery.spec.ts`

Не трогаю: PR #801 (Sound/Music), галерейную навигацию из #800, общий sidebar,
глобальные стили, память/документный анализ (DS1), тарифы и провайдеров.

## Сценарий 1 (текущий)

Удаление файла результата из backing store: галерея должна явно показать
недоступность и отключить скачивание/использование как референс, а не выдавать
битые действия. Проверка: e2e `image-gallery.spec.ts`.
