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
  const open = content.dataset.open !== "true";
  $$(".popover").forEach((p) => {
    if (p !== content) OrbitMotion.surface(p, false);
  });
  $$("[aria-expanded]").forEach((p) => p.setAttribute("aria-expanded", "false"));
  OrbitMotion.surface(content, open);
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
    $$(".popover").forEach((p) => OrbitMotion.surface(p, false));
    $$("[aria-expanded]").forEach((p) => p.setAttribute("aria-expanded", "false"));
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const trigger = $('[aria-expanded="true"]');
    $$(".popover").forEach((p) => OrbitMotion.surface(p, false));
    $$("[aria-expanded]").forEach((p) => p.setAttribute("aria-expanded", "false"));
    trigger?.focus();
    $(".searchline").hidden = true;
  }
});
let sidebarTarget = document.body.classList.contains("collapsed");
$$('[data-action="collapse"]').forEach(
  (b) =>
    (b.onclick = () => {
      sidebarTarget = !sidebarTarget;
      const panel = $(".sidebar");
      const visible = matchMedia("(max-width:650px)").matches ? sidebarTarget : !sidebarTarget;
      const live = getComputedStyle(panel);
      const from =
        live.display === "none"
          ? { opacity: 0, transform: "translateX(-14px)" }
          : { opacity: live.opacity, transform: live.transform };
      const commit = () => {
        document.body.classList.toggle("collapsed", sidebarTarget);
        if (!visible) $("main .reveal").focus();
      };
      if (visible) commit();
      OrbitMotion.animate(
        panel,
        [
          from,
          visible
            ? { opacity: 1, transform: "translateX(0)" }
            : { opacity: 0, transform: "translateX(-14px)" }
        ],
        visible ? 360 : 180,
        visible ? undefined : commit
      );
    })
);
$$('[data-action="search"]').forEach(
  (b) =>
    (b.onclick = () => {
      $(".searchline").hidden = false;
      OrbitMotion.enter($(".searchline"));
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
      OrbitMotion.surface($("#modes"), false);
      $("#brand").setAttribute("aria-expanded", "false");
      icons();
      toast("Предпросмотр режима: " + b.dataset.mode);
    })
);
$$("[data-chatmode]").forEach(
  (b) =>
    (b.onclick = () => {
      const old = $(".segmented .active").getBoundingClientRect();
      $$("[data-chatmode]").forEach((x) => {
        x.classList.toggle("active", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      const next = b.getBoundingClientRect();
      OrbitMotion.animate(
        $(".mode-indicator"),
        [{ transform: `translateX(${old.left - next.left}px)` }, { transform: "translateX(0)" }],
        360
      );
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
$("#variant-b").onclick = () => {
  const extra = $("#long-transcript");
  extra.hidden = !extra.hidden;
  $("#variant-b").setAttribute("aria-pressed", String(!extra.hidden));
  if (!extra.hidden) $("#sample-chat").click();
};
$("#new-chat").onclick = () => {
  $("#conversation").hidden = true;
  $(".welcome").hidden = false;
  OrbitMotion.enter($(".welcome"));
  $("#chat-title").textContent = "Новый чат";
  $("#prompt").value = "";
  $("#prompt").dispatchEvent(new Event("input"));
  $("#prompt").focus();
};
$("#sample-chat").onclick = () => {
  $("#conversation").hidden = false;
  $(".welcome").hidden = true;
  OrbitMotion.enter($("#conversation"));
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
variant(false);
const indicator = document.createElement("span");
indicator.className = "mode-indicator";
indicator.setAttribute("aria-hidden", "true");
$(".segmented").prepend(indicator);
function positionIndicator() {
  const b = $(".segmented .active");
  indicator.style.left = b.offsetLeft + "px";
  indicator.style.width = b.offsetWidth + "px";
}
$$("[data-chatmode]").forEach((b) => b.addEventListener("click", positionIndicator));
new ResizeObserver(positionIndicator).observe($(".segmented"));
positionIndicator();
const transcript = document.createElement("div");
transcript.id = "long-transcript";
transcript.hidden = true;
for (let i = 1; i <= 12; i++) {
  const part = document.createElement("section");
  part.className = "scroll-sample";
  part.innerHTML = `<h2>Тестовый фрагмент ${i}</h2><p>Длинная переписка для проверки прокрутки. Ёлка, йогурт, задачи и решения. Колесо мыши и тачпад сохраняют привычное управление. Новое действие сразу останавливает программный переход.</p>`;
  transcript.append(part);
}
$("#conversation").append(transcript);
$("#scroll-bottom").onclick = () => OrbitMotion.scrollTo($("#thread"), $("#thread").scrollHeight);
$("#scroll-top").onclick = () => OrbitMotion.scrollTo($("#thread"), 0);
