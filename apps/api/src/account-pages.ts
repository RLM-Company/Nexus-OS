import { brand, companion, horizon } from "./account-art.js";

// These routes are served by the API before the web client loads.
const css = `
:root{color-scheme:light;--text:#211e29;--muted:#675f75;--panel:#f6f5f9;--line:#dedbe7;--paper:#fff;--accent:#6831d9;--action:#6934dc;--radius-control:13px;--ease:cubic-bezier(.22,1,.36,1);font:100%/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--text);background:var(--paper)}
*{box-sizing:border-box}
body{position:relative;margin:0;min-height:100vh;min-height:100svh;display:flex;flex-direction:column;isolation:isolate}
body:before,.horizon{position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none}
body:before{content:"";background:radial-gradient(ellipse 42% 60% at 0% 95%,#cca7ff66,transparent),radial-gradient(ellipse 39% 63% at 100% 89%,#a697ff59,transparent)}
.horizon{opacity:.83}
header{position:absolute;top:clamp(20px,3vw,42px);left:clamp(22px,3.4vw,54px);display:flex;align-items:center;gap:8px;font-size:1.5rem;font-weight:750;letter-spacing:-.055em}
main{width:min(100% - 40px,392px);margin:auto;padding:32px 0 max(36px,env(safe-area-inset-bottom));overflow-wrap:anywhere}
main.wide{width:min(100% - 40px,510px)}
.greeting{position:relative;width:fit-content;margin:0 auto 13px;line-height:0}
.greeting:before,.greeting:after{content:"";position:absolute;background:var(--accent);width:12px;height:15px;clip-path:polygon(50% 0,63% 37%,100% 50%,63% 63%,50% 100%,37% 63%,0 50%,37% 37%)}
.greeting:before{left:-17%;top:23%;background:#c298ff}
.greeting:after{right:-16%;top:61%;background:#fc8ed4}
.k-friend{width:clamp(68px,10svh,98px);filter:drop-shadow(0 6px 16px #ab42ff42)}
.k-wink{display:none}
body:has(input[type=password]:focus) .k-open{display:none}
body:has(input[type=password]:focus) .k-wink{display:inline}
h1,h2,p,form,ul{margin:0}
h1{font-size:clamp(1.65rem,4vw,2.1rem);font-weight:680;line-height:1.16;letter-spacing:-.045em;text-wrap:balance;margin:0 0 9px}
main:not(.wide)>h1,main:not(.wide)>h1+p{text-align:center}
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
input:not([type=checkbox],[type=radio]){background:var(--paper);border:1px solid var(--line);border-radius:var(--radius-control);padding:12px 14px;min-height:48px;display:block;width:100%;font-size:1rem;margin-top:6px;transition:border-color .18s,box-shadow .18s}
input::placeholder{color:var(--muted);opacity:1}
input:not([type=checkbox],[type=radio]):focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--text) 9%,transparent)}
input[type=checkbox]{accent-color:var(--accent);margin:0;flex:none;width:17px;height:17px}
.remember{cursor:pointer;display:flex;align-items:center;gap:9px;min-height:42px;width:fit-content;margin:6px 0 0;font-weight:400}
a,summary{color:var(--accent);text-decoration:underline;text-underline-offset:4px;text-decoration-color:var(--line);cursor:pointer}
a:hover,summary:hover{text-decoration-color:currentColor}
button,.button{display:flex;align-items:center;justify-content:center;gap:10px;min-height:48px;padding:12px 16px;width:100%;margin-top:20px;font-size:.96rem;font-weight:550;line-height:1.35;cursor:pointer;background:var(--action);color:white;border:1px solid transparent;border-radius:var(--radius-control);text-decoration:none;transition:opacity .15s,transform .28s var(--ease)}
.button,button:disabled,li button{background:var(--paper);border-color:var(--line);color:var(--text);margin-top:10px}
button:disabled{color:var(--muted);cursor:default}
button:not(:disabled):hover,.button:hover{opacity:.82}
button:not(:disabled):active,.button:active{transform:scale(.985)}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
form>p,.hint,.small{font-size:.84rem;margin-top:8px}

.separator{display:flex;align-items:center;gap:16px;margin:22px 0 15px;font-size:.84rem}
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
.entry{position:relative;color:var(--muted)}
.entry svg{position:absolute;left:15px;top:50%;transform:translateY(-50%);pointer-events:none}
.entry:focus-within{color:var(--accent)}
.entry input:not([type=checkbox],[type=radio]){padding-left:44px;color:var(--text);margin:0}
input::placeholder{color:var(--muted)}
.options{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0 10px;margin:6px 0 10px}
.options label,.options a{font-size:.875rem;display:flex;align-items:center;min-height:44px;margin:0}
.options+button{margin-top:0}
.providers{display:flex;flex-wrap:wrap;gap:12px;margin:0}
.providers .button{flex:1 1 145px;margin:0;gap:9px}
.providers .button:hover{opacity:1;background:var(--panel);border-color:var(--accent)}
.providers svg,.entry svg,button svg{flex:none}
form[action="/auth/login"] button,form[action="/auth/register"] button{min-height:50px;box-shadow:0 4px 12px #5622c21f}
button[type=submit] svg{transition:transform .2s var(--ease)}
button[type=submit]:hover svg{transform:translateX(3px)}
button.passkey:disabled{background:transparent;border:0;min-height:36px;margin:12px 0 0;padding:5px;font-weight:450;font-size:.86rem}
.foot+.foot{margin-top:8px;font-size:.84rem}
.foot a,.options a{font-weight:550;text-decoration:none}
.foot a:hover,.options a:hover{text-decoration:underline}
[role=alert]{border-left:3px solid #e85576}
/* Account controls, sessions and recovery */
.wide{--tint:color-mix(in srgb,var(--accent) 8%,var(--paper));--danger:#b32a50}
.wide>h1{font-size:clamp(1.6rem,4vw,2rem)}
.wide>h1+p{margin-top:0}
.wide>details,.wide>nav,.sessions li,.activity,.codes{border:1px solid var(--line);border-radius:16px;background:var(--paper)}
.wide>details{margin-top:10px}
.wide>details:first-of-type,.wide>nav{margin-top:22px}
.wide>details>summary,nav a{font-size:.94rem;font-weight:550;min-height:54px;padding:12px 16px;justify-content:flex-start;gap:12px;text-decoration:none;color:var(--text);border-radius:15px}
.wide>details>summary:hover,nav a:hover{background:var(--panel)}
.wide summary svg,nav svg,.sessions svg{color:var(--accent);flex:none}
.wide>details>summary:after,nav a:after{margin-left:auto;flex:none;margin-right:3px}
.wide details form{padding:0 16px 16px}
.wide details form p{padding:0;background:none;color:var(--muted);font-size:.84rem}
.wide details[open] summary{color:var(--accent)}
.wide details[open] form>label:first-child{margin-top:6px}
.wide>p>a:not(.button),.wide>a:not(.button),.notice+p a{display:inline-flex;align-items:center;min-height:44px;font-size:.92rem;font-weight:550;gap:10px;text-decoration:none}
.wide>p>a:not(.button):before,.notice+p a:before{content:"";width:7px;height:7px;border:solid currentColor;border-width:0 0 1.6px 1.6px;transform:rotate(45deg)}
.wide>a.button{width:100%}
.wide form[action$="/logout"] button,.wide form[action$="/revoke"] button,.wide form[action$="/remove"] button{color:var(--danger);background:var(--paper);border-color:var(--line)}
.wide form[action$="/logout"] button{border:0;background:transparent}
.wide form:has([name=all_others]) button{color:var(--accent)}
.wide form+form{padding:0;border:0;margin-top:10px}
.wide form+form button{margin-top:0}
.sessions li{padding:17px 18px}
.sessions li+li{margin-top:12px}
.sessions strong{display:flex;gap:10px;align-items:center}
.sessions li.current{border-color:color-mix(in srgb,var(--accent) 35%,var(--line));background:var(--tint)}
.sessions dl{display:grid;grid-template-columns:1fr auto;gap:5px 12px;font-size:.85rem;margin:14px 0 0}
.sessions dt,.activity span{color:var(--muted)}
.sessions dd{margin:0;font-variant-numeric:tabular-nums}
.sessions li button{width:auto;padding:9px 14px;min-height:44px;margin:16px 0 0;font-size:.86rem}
.activity{padding:0 18px}
.activity li:first-child{border-top:none}
.activity li{align-items:center;gap:3px 12px;padding:15px 0 15px 19px;position:relative}
.activity li:before{content:"";position:absolute;left:0;top:23px;width:7px;height:7px;border-radius:50%;background:var(--accent)}
.activity .failed:before{background:var(--danger)}
.activity .ended:before{background:var(--muted)}
.activity strong{font-size:.9rem;font-weight:560}
.activity span{font-size:.8rem;font-variant-numeric:tabular-nums}
.codes{display:grid;grid-template-columns:1fr;gap:7px;padding:12px;counter-reset:backup}
.codes li:before{content:counter(backup,decimal-leading-zero);color:var(--muted);font:500 .78rem system-ui;user-select:none}
.codes li{display:flex;align-items:center;justify-content:center;gap:14px;min-width:0;counter-increment:backup;border:0;border-radius:9px;background:var(--panel);text-align:center;overflow-wrap:anywhere;letter-spacing:.04em}
main>code{color:var(--accent);font-weight:600;letter-spacing:.06em;text-align:center}
main:not(.wide)>a{margin-inline:auto}
main>code+p,.notice+p{text-align:center}
main input[name=code]{text-align:center;letter-spacing:.11em}
.method-choice{display:flex;gap:8px;flex-wrap:wrap}
.method-choice label{display:flex;align-items:center;gap:8px;margin:0;padding:11px 14px;border:1px solid var(--line);border-radius:12px;flex:1;cursor:pointer}
.method-choice label:has(:checked){background:var(--tint);border-color:var(--accent)}
.method-choice input[type=radio]{accent-color:var(--accent);margin:0;width:17px;height:17px;min-height:0;padding:0}
@media(prefers-color-scheme:dark){.wide{--danger:#ff93a7}}
@media(max-width:500px){
 .sessions dl{grid-template-columns:1fr;gap:1px}
 .sessions dt:not(:first-child){margin-top:7px}
 .sessions li button{width:100%}
 .wide>details>summary,nav a{font-size:.89rem;gap:8px;padding:12px}
 .codes{padding:8px;gap:6px;grid-template-columns:1fr}
 .codes li{font-size:clamp(.70rem,3.55vw,.87rem);gap:6px;letter-spacing:0}
 .codes li:before{display:none}
}
@media(prefers-color-scheme:dark){
 :root{color-scheme:dark;--text:#f7f5ff;--muted:#bcb6cc;--panel:#262330;--line:#494456;--paper:#16141e;--accent:#c3aaff;--action:#723ce4}
 .horizon{opacity:.33}
 body:before{opacity:.5}
 input:not([type=checkbox],[type=radio]),.providers .button{background:var(--panel)}
}
@media(max-width:980px){
 .horizon{width:140%;left:-20%}
 body:before{opacity:.38}
}
@media(max-width:910px){.wide{padding-top:84px}}
@media(max-width:760px){
 header{position:static;margin:18px 20px 0;font-size:1.23rem;gap:5px}
 header svg{width:28px;height:28px}
 main,main.wide{padding-top:18px}
 .horizon{position:absolute;height:135px;top:auto;width:100%;left:0;opacity:.29;animation:none}
 body:before{display:none}
 .k-friend{width:68px}
 .greeting{margin-bottom:10px}
 .options a,.options label{font-size:.82rem}
 .providers .button{flex-basis:125px;font-size:.89rem}
}
@media(max-width:370px){
 .options{margin:5px 0 7px}
 .options a{margin-left:auto}
 form[action="/auth/login"]:has(.options a){display:grid;grid-template-columns:1fr auto;align-items:center}
 form[action="/auth/login"]>*{grid-column:1/-1}
 form[action="/auth/login"]:has(.options a) label[for=password]{grid-column:1;grid-row:3;margin:0}
 .options:has(a){display:contents}
 .options a{grid-column:2;grid-row:3}
 .options .remember{grid-column:1/-1}
 .options+button{margin-top:5px}
 form[action="/auth/login"] .entry:first-of-type{margin-bottom:5px}
}
@media(max-height:740px){
 .k-friend{width:60px}
 main>form{margin-top:18px}
 .separator,.foot{margin-top:16px}
}
@media(prefers-reduced-motion:no-preference){
 main{animation:appear .32s var(--ease)}
 .k-friend{animation:drift 5s ease-in-out infinite}
 @media(min-width:761px){.horizon{animation:rise 16s ease-in-out infinite;transform-origin:bottom}}
 @keyframes appear{from{opacity:0;transform:translateY(6px)}}
 @keyframes drift{50%{transform:translateY(-4px) rotate(3deg)}}
 @keyframes rise{50%{transform:scale(1.045,1.08)}}
}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
@media print{header,.greeting,.horizon,body:before,button{display:none}main,main.wide{width:100%;padding:0}}
`;
export function accountPage(title: string, content: string, wide = false) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · Kosmora</title><style>${css}</style></head>
 <body>${horizon}<header>${brand}Kosmora</header>
 <main${wide ? ' class="wide"' : ""}>${wide ? "" : '<div class="greeting">' + companion + "</div>"}<h1>${title}</h1>${content}</main></body></html>`;
}

const icons = {
  shield: '<path d="M12 2 3.5 5.5V11q0 7 8.5 11 8.5-4 8.5-11V5.5Z"/><path d="m8 12 3 3 5-6"/>',
  device: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2"/>',
  key: '<circle cx="8" cy="15" r="5"/><path d="m12 11 9-9m-4 4 3 3m-6 0 2 2"/>',
  name: '<circle cx="12" cy="8" r="4"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/>',
  email:
    '<rect x="2.5" y="4.5" width="19" height="15" rx="3.5"/><path d="m3.5 6.5 7 5a2.5 2.5 0 0 0 3 0l7-5"/>',
  password:
    '<rect x="4" y="10" width="16" height="11" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3M12 14.5v2"/>',
  arrow: '<path d="M4 12h16m-7-7 7 7-7 7"/>'
};
export function icon(key: keyof typeof icons) {
  return `<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;
}
const googleMark = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24"><path fill="#4285f4" d="M22.6 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.94a5.08 5.08 0 0 1-2.2 3.32v2.76h3.56c2.09-1.93 3.3-4.77 3.3-8.09Z"/><path fill="#34a853" d="M12 23c2.97 0 5.46-.98 7.3-2.66l-3.56-2.76c-.99.66-2.25 1.05-3.74 1.05a6.6 6.6 0 0 1-6.2-4.56H2.12v2.84A11 11 0 0 0 12 23Z"/><path fill="#fbbc05" d="M5.8 14.07a6.6 6.6 0 0 1 0-4.14V7.09H2.12a11 11 0 0 0 0 9.82Z"/><path fill="#ea4335" d="M12 5.37c1.62 0 3.08.56 4.22 1.65l3.16-3.16A10.6 10.6 0 0 0 12 1a11 11 0 0 0-9.88 6.09L5.8 9.93A6.6 6.6 0 0 1 12 5.37Z"/></svg>`;
const microsoftMark = `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 21 21"><path fill="#f25022" d="M0 0h10v10H0z"/><path fill="#7fba00" d="M11 0h10v10H11z"/><path fill="#00a4ef" d="M0 11h10v10H0z"/><path fill="#ffb900" d="M11 11h10v10H11z"/></svg>`;
const passkey = `<button type="button" disabled class="passkey"><svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="4"/><path d="M1 20c0-7 11-7 12-2M19 14v7l1.5-1.6L19 18l1.5-1.5"/><circle cx="19" cy="11" r="3"/></svg>Ключ доступа<span class="future">Скоро</span></button>`;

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
  const providers = existingOnly
    ? ""
    : [
        google
          ? `<a class="button" href="/auth/google" aria-label="Продолжить с Google">${googleMark}Google</a>`
          : "",
        microsoft
          ? `<a class="button" href="/auth/microsoft" aria-label="Продолжить с Microsoft">${microsoftMark}Microsoft</a>`
          : ""
      ].join("");
  const methods = providers
    ? `<div class="separator">${email ? "или" : "Продолжить с помощью"}</div><div class="providers">${providers}</div>`
    : "";
  const messenger =
    !existingOnly && telegram
      ? '<div id="telegram-login-widget"><p>Вход через Telegram доступен после настройки провайдера.</p></div>'
      : "";
  const recovery = !existingOnly && canReset;
  const intro = register && email ? "Пришлём ссылку для подтверждения на почту." : "";
  const options = `<div class="options"><label class="remember"><input type="checkbox" name="remember" value="on"> Запомнить на 30 дней</label>${recovery ? '<a href="/forgot-password">Забыли пароль?</a>' : ""}</div>`;
  const name = `<label for="name">Имя</label><div class="entry">${icon("name")}<input id="name" name="name" type="text" placeholder="Ваше имя" autocomplete="name" required maxlength="80"></div>`;
  const fields =
    email || (existingOnly && !register)
      ? `<form action="${register ? "/auth/register" : "/auth/login"}" method="post">
    ${register ? name : ""}
    <label for="email">Электронная почта</label><div class="entry">${icon("email")}<input id="email" name="email" type="email" placeholder="name@example.com" autocomplete="email" spellcheck="false" required maxlength="254"></div>
    <label for="password">Пароль</label><div class="entry">${icon("password")}<input id="password" name="password" type="password" autocomplete="${register ? "new-password" : "current-password"}" minlength="12" maxlength="512" required ${register ? 'aria-describedby="length"' : ""}></div>
    ${register ? '<p id="length">Не менее 12 символов</p>' : options}
    <button type="submit">${register ? "Создать аккаунт" : "Войти"}${icon("arrow")}</button>
    </form>`
      : providers
        ? ""
        : "<p>Вход по email пока не настроен.</p>";
  const foot = existingOnly
    ? "<details><summary>Как получить доступ?</summary><p>Вход доступен владельцу. Регистрация и восстановление пароля по почте пока закрыты.</p></details>"
    : register
      ? '<p class="foot">Уже есть аккаунт? <a href="/login">Войти</a></p>'
      : '<p class="foot">Нет аккаунта? <a href="/register">Создать аккаунт</a></p>';
  return accountPage(
    register ? "Регистрация" : "Вход в Kosmora",
    `
   ${intro ? `<p>${intro}</p>` : ""}${message ? `<p role="status">${message}</p>` : ""}
   ${fields}${methods}${messenger}${register ? "" : passkey}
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
