const $ = (s) => document.querySelector(s),
  $$ = (s) => [...document.querySelectorAll(s)];
function icons() {
  $$("i[data-icon]").forEach((i) => {
    i.innerHTML = `<svg aria-hidden="true"><use href="#${i.dataset.icon}"></use></svg>`;
  });
}
icons();
let toastTimer;
function toast(text) {
  $("#toast").textContent = text;
  $("#toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("show"), 2400);
}
function pop(trigger, content) {
  const open = content.hidden;
  $$(".popover").forEach((p) => (p.hidden = true));
  $$("[aria-expanded]").forEach((p) => p.setAttribute("aria-expanded", "false"));
  content.hidden = !open;
  trigger.setAttribute("aria-expanded", String(open));
}
[
  ["#brand", "#modes"],
  ["#attach", "#tools"],
  ["#model", "#model-menu"]
].forEach(([t, p]) => ($(t).onclick = () => pop($(t), $(p))));
$("#chat-more").onclick = (e) => {
  const m = $("#chat-menu");
  pop(e.currentTarget, m);
  const r = e.currentTarget.getBoundingClientRect();
  m.style.left = Math.min(r.right + 12, innerWidth - 222) + "px";
  m.style.top = Math.min(r.top, innerHeight - 210) + "px";
};
document.addEventListener("click", (e) => {
  if (!e.target.closest(".popover,.anchor,#brand,#chat-more")) {
    $$(".popover").forEach((p) => (p.hidden = true));
    $$("[aria-expanded]").forEach((p) => p.setAttribute("aria-expanded", "false"));
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $$(".popover").forEach((p) => (p.hidden = true));
    $("#model").setAttribute("aria-expanded", "false");
    $(".searchline").hidden = true;
  }
});
$$('[data-action="collapse"]').forEach(
  (b) => (b.onclick = () => document.body.classList.toggle("collapsed"))
);
$$('[data-action="search"]').forEach(
  (b) =>
    (b.onclick = () => {
      $(".searchline").hidden = false;
      $(".searchline input").focus();
    })
);
$("#close-search").onclick = () => {
  $(".searchline").hidden = true;
  $(".answer").classList.remove("search-match");
};
$(".searchline input").oninput = (e) => {
  $(".answer").classList.toggle(
    "search-match",
    !!e.target.value &&
      $(".answer").textContent.toLowerCase().includes(e.target.value.toLowerCase())
  );
};
$$("[data-demo]").forEach(
  (b) => (b.onclick = () => toast(`${b.dataset.demo} — здесь показан только дизайн`))
);
$$("[data-mode]").forEach(
  (b) =>
    (b.onclick = () => {
      $("#brand").innerHTML = b.dataset.mode + ' <i data-icon="chevron"></i>';
      $("#modes").hidden = true;
      icons();
      toast("Предпросмотр режима: " + b.dataset.mode);
    })
);
$$("[data-chatmode]").forEach(
  (b) =>
    (b.onclick = () => {
      $$("[data-chatmode]").forEach((x) => {
        x.classList.toggle("active", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
    })
);
function variant(focus) {
  document.body.classList.toggle("focus", focus);
  $("#variant-a").classList.toggle("active", !focus);
  $("#variant-b").classList.toggle("active", focus);
  $("#variant-a").setAttribute("aria-pressed", String(!focus));
  $("#variant-b").setAttribute("aria-pressed", String(focus));
}
$("#variant-a").onclick = () => variant(false);
$("#variant-b").onclick = () => variant(true);
$("#new-chat").onclick = () => {
  $("#conversation").hidden = true;
  $(".welcome").hidden = false;
  $("#chat-title").textContent = "Новый чат";
  $("#prompt").value = "";
  $("#prompt").dispatchEvent(new Event("input"));
  $("#prompt").focus();
};
$("#sample-chat").onclick = () => {
  $("#conversation").hidden = false;
  $(".welcome").hidden = true;
  $("#chat-title").textContent = "Подготовка к запуску";
};
$("#prompt").oninput = (e) => {
  e.target.style.height = "auto";
  e.target.style.height = Math.min(e.target.scrollHeight, 140) + "px";
  const text = !!e.target.value.trim();
  $("#send").setAttribute("aria-label", text ? "Отправить сообщение" : "Голосовой помощник");
  $("#send i").dataset.icon = text ? "arrow" : "audio";
  icons();
};
$$("[data-prompt]").forEach(
  (b) =>
    (b.onclick = () => {
      $("#prompt").value = b.dataset.prompt;
      $("#prompt").dispatchEvent(new Event("input"));
      $("#prompt").focus();
    })
);
$("#composer").onsubmit = (e) => {
  e.preventDefault();
  toast(
    $("#prompt").value.trim()
      ? "Это дизайн-превью: запрос модели не отправлен"
      : "Голосовой помощник — предпросмотр кнопки"
  );
};
$("#fast").onclick = () => {
  const on = $("#fast").getAttribute("aria-pressed") !== "true";
  $("#fast").setAttribute("aria-pressed", String(on));
  toast(on ? "Предпросмотр: ускоренный режим выбран" : "Предпросмотр: обычный режим");
};
$("#effort").oninput = (e) =>
  ($("#effort-label").textContent = ["Низкое", "Среднее", "Высокое", "Максимальное"][
    e.target.value
  ]);
$("#autonomy").oninput = (e) =>
  ($("#autonomy-label").textContent = ["Минимальная", "Средняя", "Высокая", "Максимальная"][
    e.target.value
  ]);
$("#copy-answer").onclick = async () => {
  try {
    await navigator.clipboard.writeText($(".answer").innerText);
    toast("Текст примера скопирован");
  } catch {
    toast("Браузер не разрешил копирование");
  }
};
if (new URLSearchParams(location.search).get("variant") === "focus") variant(true);

// New direction: both review controls switch real preview states, not old directions.
$("#variant-a").onclick = () => $("#sample-chat").click();
$("#variant-b").onclick = () => $("#new-chat").click();
$("#new-chat").click();
