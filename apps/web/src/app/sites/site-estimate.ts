import type { SitePage } from "./site-project";

export function estimatePage(slug: string): SitePage {
  if (!/^[a-z][a-z0-9-]{0,39}$/u.test(slug) || slug === "index") throw Error("INVALID_PAGE_SLUG");
  return {
    slug,
    title: "Расчёт стоимости",
    html: `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Расчёт стоимости</title></head>
<body><main><h1>Расчёт стоимости</h1>
<form method="dialog" data-site-form="estimate">
<label>Вариант <select name="price" required>
<option value="1000">Базовый · 1 000 ₽</option>
<option value="1500">Расширенный · 1 500 ₽</option>
</select></label>
<label>Количество <input name="quantity" type="number" value="1" min="1" max="10000" required></label>
<button type="submit">Рассчитать</button>
<output aria-live="polite"></output>
</form>
<p>Предварительный расчёт. Данные не отправляются.</p></main></body></html>`
  };
}
