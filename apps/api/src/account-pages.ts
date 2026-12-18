// The authentication gateway serves HTML before Next is reachable. Keep it
// script-free, with Orbit's monochrome surface, control and motion tokens.
const css = `
:root{color-scheme:light;--text:#202020;--muted:#616165;--panel:#f8f8f8;--line:#dedee0;--paper:#fff;--radius-control:10px;--radius-container:20px;--ease:cubic-bezier(.22,1,.36,1);font:100%/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--text);background:var(--paper)}
*{box-sizing:border-box}
body{margin:0;display:grid;grid-template-columns: minmax(0,1fr) minmax(480px,1fr);min-height:100vh;min-height:100svh}
aside{position:sticky;top:14px;height:calc(100vh - 28px);height:calc(100svh - 28px);margin:14px 0 14px 14px;overflow:hidden;border-radius:var(--radius-container);isolation:isolate;color:#fff;background:#0d0d10}
.sky{position:absolute;inset:0;width:100%;height:100%;z-index:-1}
.brand{position:absolute;left:clamp(24px,3vw,54px);top:clamp(22px,3vw,50px);font-size:1.55rem;font-weight:600;letter-spacing:-.05em;line-height:1.2}
.caption{position:absolute;bottom:clamp(22px,3vw,50px);left:clamp(24px,3vw,54px);display:flex;align-items:center;gap:12px;font-size:.81rem;color:#ddd;letter-spacing:.03em}
.caption::before{content:"";width:28px;height:1px;background:currentColor}
main{width:min(100% - 72px,390px);min-width:0;margin:auto;padding:clamp(40px,7vh,90px) 0;overflow-wrap:anywhere}
main.wide{width:min(100% - 64px,490px)}
h1,h2,p,form,ul{margin:0}
h1{hyphens:auto;font-size:clamp(1.95rem,3vw,2.38rem);font-weight:600;line-height:1.14;letter-spacing:-.046em;text-wrap:balance;margin-bottom:14px}
h2{font-size:1.12rem;font-weight:600;letter-spacing:-.018em;line-height:1.25}
p,main>div{color:var(--muted);font-size:.94rem;line-height:1.52;text-wrap:pretty}
main>a{display:block;width:fit-content}
.activity li{display:flex;flex-wrap:wrap;justify-content:space-between;gap:8px}
main>*+*,form+form{margin-top:20px}
h1+p{margin-top:0}
main>form{margin-top:26px}
label,.label{display:block;color:var(--text);font-size:.89rem;font-weight:550;margin:16px 0 7px}
label:first-child{margin-top:0}
input,button,.button,summary{font:inherit;color:inherit}
input:not([type=checkbox]){background:var(--paper);border:1px solid var(--line);border-radius:var(--radius-control);padding:12px 14px;min-height:48px;display:block;width:100%;font-size:1rem;margin-top:6px;transition:border-color .18s,box-shadow .18s}
input::placeholder{color:var(--muted);opacity:1}
input:not([type=checkbox]):focus{border-color:var(--text);box-shadow:0 0 0 3px color-mix(in srgb,var(--text) 9%,transparent)}
input[type=checkbox]{accent-color:var(--text);margin:0;flex:none;width:17px;height:17px}
.remember{cursor:pointer;display:flex;align-items:center;gap:9px;min-height:42px;width:fit-content;margin:6px 0 0;font-weight:400}
a,summary{color:var(--text);text-decoration:underline;text-underline-offset:4px;text-decoration-color:var(--line);cursor:pointer}
a:hover,summary:hover{text-decoration-color:currentColor}
button,.button{display:flex;align-items:center;justify-content:center;gap:10px;min-height:48px;padding:12px 16px;width:100%;margin-top:20px;font-size:.96rem;font-weight:550;line-height:1.35;cursor:pointer;background:var(--text);color:var(--paper);border:1px solid transparent;border-radius:var(--radius-control);text-decoration:none;transition:opacity .15s,transform .28s var(--ease)}
.button,button:disabled,li button{background:var(--paper);border-color:var(--line);color:var(--text);margin-top:10px}
button:disabled{color:var(--muted);cursor:default}
button:not(:disabled):hover,.button:hover{opacity:.82}
button:not(:disabled):active,.button:active{transform:scale(.985)}
:focus-visible{outline:2px solid var(--text);outline-offset:3px}
form>p,.hint,.small{font-size:.84rem;margin-top:8px}
form .remember+button{margin-top:12px}
.separator{display:flex;align-items:center;gap:16px;margin:24px 0 15px;font-size:.84rem}
.separator:before,.separator:after{content:"";height:1px;flex:1;background:var(--line)}
.future{font-weight:500;line-height:1.5;background:var(--panel);color:var(--muted);border:1px solid var(--line);padding:1px 8px;border-radius:20px;font-size:.75rem}
.foot{font-size:.89rem;text-align:center;margin-top:22px}
details{margin-top:16px;font-size:.89rem}
summary{list-style:none;min-height:38px;display:flex;align-items:center;justify-content:center;gap:8px}
summary::-webkit-details-marker{display:none}
summary:after{content:"";width:6px;height:6px;transform:rotate(45deg);border-right:1.5px solid;border-bottom:1.5px solid;margin-bottom:3px}
details[open] summary:after{transform:rotate(225deg);margin:4px 0 0}
details p,[role=status],.notice{padding:14px 16px;border-radius:var(--radius-control);color:var(--text);background:var(--panel);font-size:.9rem}
nav{border:1px solid var(--line);border-radius:14px}
nav p+p{border-top:1px solid var(--line)}
nav a{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;text-decoration:none}
nav a:hover{background:var(--panel);border-radius:12px}
nav a::after{content:"";width:7px;height:7px;flex-shrink:0;border-top:1.5px solid var(--muted);border-right:1.5px solid var(--muted);transform:rotate(45deg)}
form[action="/auth/logout"]{margin-top:8px}
form[action="/auth/logout"] button{color:var(--muted);background:none;margin:0}
ul{list-style:none;padding:0}
li,.wide form+form{border-top:1px solid var(--line);padding:16px 0}
li p{font-size:.88rem;margin:5px 0}
li form{margin:0}
code,input[name=code]{font-variant-numeric:tabular-nums;font-family:ui-monospace,Consolas,monospace}
main>code{display:block;padding:14px;border:1px solid var(--line);background:var(--panel);border-radius:10px;user-select:all;word-break:break-all}
.codes li{font-size:.92rem;padding:9px 0;user-select:all}
[hidden]{display:none}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--text:#f6f6f6;--muted:#bcbcc2;--panel:#252527;--line:#48484c;--paper:#171719}}
@media(max-width:820px){
 body{display:block}aside{position:relative;top:0;margin:10px;height:clamp(96px,21svh,200px);border-radius:16px}
 .brand{top:50%;left:6%;transform:translateY(-50%);font-size:1.35rem}
 .sky{left:25%;width:100%;height:180%;top:-40%;mask-image:linear-gradient(90deg,transparent,#000 15%)}.caption{display:none}
 main,main.wide{width:min(100% - 44px,430px);padding:28px 0 max(36px,env(safe-area-inset-bottom))}
 h1{font-size:1.9rem}
}
@media(max-height:520px) and (max-width:820px){aside{height:68px}main{padding-top:15px}}
@media(prefers-reduced-motion:no-preference){main{animation:appear .38s var(--ease)}@keyframes appear{from{opacity:.2;transform:translateY(5px)}}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
@media print{body{display:block}aside,button{display:none}main,main.wide{width:100%;padding:0}}
`;

// One static drawing for every screen. No image requests, scripts or web fonts.
function saturn() {
  let n = 29;
  const rand = () => (n = (n * 16807) % 2147483647) / 2147483647;
  const items = (count: number, make: (index: number) => string) =>
    Array.from({ length: count }, (_, i) => make(i)).join("");
  const stars = items(
    200,
    () => `M${Math.round(rand() * 800)} ${Math.round(rand() * 1260 - 180)}h.2`
  );
  const bright = items(
    25,
    () => `M${Math.round(rand() * 800)} ${Math.round(rand() * 1260 - 180)}h.2`
  );
  const rings = items(
    42,
    (i) =>
      `<ellipse rx="${246 + i * 3}" ry="${58 + i * 0.73}" opacity="${(i >= 29 && i <= 31 ? 0.04 : 0.13 + rand() * 0.65).toFixed(2)}"/>`
  );
  const bands = items(60, () => {
    const y = Math.round(rand() * 420 - 210);
    return `M-250 ${y}q250 40 500 0`;
  });
  return `<svg class="sky" aria-hidden="true" viewBox="0 0 800 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
 <defs>
 <radialGradient id="space"><stop stop-color="#343438"/><stop offset="1" stop-color="#0d0d10"/></radialGradient>
 <radialGradient id="light" cx=".2" cy=".09" r=".89"><stop stop-color="#fff"/><stop offset=".2" stop-color="#dedede"/><stop offset=".43" stop-color="#919194"/><stop offset=".63" stop-color="#454549"/><stop offset=".79" stop-color="#1b1b1e"/><stop offset="1" stop-color="#07070a"/></radialGradient>
 <linearGradient id="dust" x2=".65" y2="1"><stop stop-color="#777"/><stop offset=".4" stop-color="#fafafa"/><stop offset="1" stop-color="#929292"/></linearGradient>
 <clipPath id="disc"><circle r="200"/></clipPath><clipPath id="front"><rect x="-400" width="800" height="128"/></clipPath>
 <g id="rings" fill="none" stroke="url(#dust)" stroke-width="2.8">${rings}</g>
 </defs>
 <path fill="url(#space)" d="M0 -300h800v1500H0z"/>
 <g stroke="white" stroke-linecap="round"><path opacity=".47" stroke-width="1.25" d="${stars}"/><path opacity=".75" stroke-width="2" d="${bright}"/></g>
 <g transform="translate(400 451) rotate(-23)">
 <use href="#rings"/>
 <circle r="200" fill="url(#light)"/>
 <g clip-path="url(#disc)" fill="none"><path d="${bands}" stroke="#fff" opacity=".045" stroke-width="1.3"/><path d="M-231 -13Q0 68 232 0" stroke="#111" stroke-width="29" opacity=".44"/></g>
 <g clip-path="url(#front)"><use href="#rings"/></g></g>
 <circle cx="602" cy="703" r="39" fill="url(#light)"/><circle cx="235" cy="169" r="12" fill="url(#light)"/>
 </svg>`;
}
const art = saturn();
export function accountPage(title: string, content: string, wide = false) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Kosmora</title><style>${css}</style></head>
 <body><aside aria-hidden="true">${art}<span class="brand">Kosmora</span><span class="caption">Сатурн · VI</span></aside>
 <main${wide ? ' class="wide"' : ""}><h1>${title}</h1>${content}</main></body></html>`;
}

const passkey = `<button type="button" disabled><svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="4"/><path d="M1 20c0-7 11-7 12-2M19 14v7l1.5-1.6L19 18l1.5-1.5"/><circle cx="19" cy="11" r="3"/></svg>Ключ доступа<span class="future">Скоро</span></button>`;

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
  const intro = register
    ? "Укажите имя и почту. Для активации аккаунта понадобится ссылка из письма."
    : existingOnly
      ? "Войдите в своё рабочее пространство."
      : "Продолжите работу с чатами и проектами.";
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
   <p>${intro}</p>${message ? `<p role="status">${message}</p>` : ""}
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
