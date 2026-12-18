// The API renders these forms before the web app is available.
// Keep this fallback self-contained and independent of the final theme.
const css = `
  :root { font: 100%/1.5 system-ui,sans-serif; color: #202020; background: #f7f7f7 }
  * { box-sizing: border-box }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px }
  main { width: min(100%, 420px); min-width: 0; padding: clamp(16px, 5vw, 28px); background: white; border: 1px solid #ddd; border-radius: 12px; overflow-wrap: anywhere }
  main.wide { width: min(100%, 640px) }
  h1 { margin: 0; font-size: 1.5rem; line-height: 1.25 }
  h2 { font-size: 1.125rem }
  p, .separator { color: #555 }
  label, main > a, code { display: block; margin-top: 14px }
  input:not([type=checkbox]), button, .button { display: block; width: 100%; padding: 10px 12px; font: inherit; border: 1px solid #aaa; border-radius: 6px; margin-top: 6px }
  button, .button { background: #202020; color: white; border-color: #202020; margin-top: 16px; text-align: center; text-decoration: none; cursor: pointer }
  button:disabled { color: #555; background: #eee; border-color: #ddd; cursor: default }
  a, summary { color: inherit; cursor: pointer }
  :focus-visible { outline: 2px solid #245dc1; outline-offset: 3px }
  .separator, details { margin-top: 18px }
  .foot, .hint, .separator, .remember, #length { font-size: .9rem }
  [role=alert] { color: #9c2020 }
  ul { padding: 0; list-style: none }
  li { border-top: 1px solid #ddd; padding: 10px 0 }
  li span { display: block }
  code { user-select: all; word-break: break-all }
  li code { margin-top: 0 }
`;

export function accountPage(title: string, content: string, wide = false) {
  return `<!doctype html><html lang="ru"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} · Kosmora</title><style>${css}</style></head>
    <body><main${wide ? ' class="wide"' : ""}><h1>${title}</h1>${content}</main></body></html>`;
}

const passkey = '<button type="button" disabled>Ключ доступа · Скоро</button>';

export function formPage(
  kind: "login" | "register",
  message = "",
  google = false,
  email = false,
  microsoft = false,
  telegram = false,
  existingOnly = false,
  canReset = false
) {
  const register = kind === "register";
  const methods = [
    !existingOnly && google ? '<a class="button" href="/auth/google">Продолжить с Google</a>' : "",
    !existingOnly && microsoft
      ? '<a class="button" href="/auth/microsoft">Продолжить с Microsoft</a>'
      : "",
    !existingOnly && telegram
      ? '<div id="telegram-login-widget"><p>Вход через Telegram доступен после настройки провайдера.</p></div>'
      : "",
    !register ? passkey : ""
  ].join("");
  const recovery = !existingOnly && canReset;
  const intro =
    register && email ? "<p>Для активации аккаунта понадобится ссылка из письма.</p>" : "";
  const name =
    '<label for="name">Имя</label><input id="name" name="name" type="text" placeholder="Ваше имя" autocomplete="name" required maxlength="80">';
  const fields =
    email || (existingOnly && !register)
      ? `<form action="${register ? "/auth/register" : "/auth/login"}" method="post">
    ${register ? name : ""}
    <label for="email">Электронная почта</label><input id="email" name="email" type="email" placeholder="name@example.com" autocomplete="email" spellcheck="false" required maxlength="254">
    <label for="password">Пароль</label><input id="password" name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" minlength="12" maxlength="512" required ${register ? 'aria-describedby="length"' : ""}>
    ${register ? '<p id="length">Не менее 12 символов</p>' : '<label class="remember"><input type="checkbox" name="remember" value="on"> Запомнить на 30 дней</label>'}
    <button type="submit">${register ? "Создать аккаунт" : "Войти"}</button>
    ${!register && recovery ? '<p class="foot"><a href="/forgot-password">Забыли пароль?</a></p>' : ""}
    </form>`
      : "<p>Вход по email пока не настроен.</p>";
  const foot = existingOnly
    ? "<details><summary>Как получить доступ?</summary><p>Вход доступен владельцу. Регистрация и восстановление пароля по почте пока закрыты.</p></details>"
    : register
      ? '<p class="foot">Уже есть аккаунт? <a href="/login">Войти</a></p>'
      : '<p class="foot">Нет аккаунта? <a href="/register">Создать аккаунт</a></p>';
  return accountPage(
    register ? "Регистрация в Kosmora" : "Вход в Kosmora",
    `
   ${intro}${message ? `<p role="status">${message}</p>` : ""}
   ${fields}${methods ? '<div class="separator">Другие способы входа</div>' + methods : ""}
   ${foot}${register && email ? '<p class="foot"><a href="/resend-verification">Не пришло письмо подтверждения?</a></p>' : ""}`
  );
}

export function challengePage(error = false) {
  return accountPage(
    "Подтвердите вход",
    `<p>Введите шестизначный код из приложения-аутентификатора или один из резервных кодов.</p>
 ${error ? '<p role="alert" class="notice">Вход не подтверждён. Проверьте код или войдите заново.</p>' : ""}
 <form method="post" action="/auth/mfa"><label for="otp">Код входа</label><input id="otp" name="code" maxlength="32" autocomplete="one-time-code" spellcheck="false" autocapitalize="off" required><button>Войти</button></form>
 <p class="foot"><a href="/login">Вернуться к входу</a></p>`
  );
}
