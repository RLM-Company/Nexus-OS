/* Isolated, synthetic design preview. No network, model calls or production data. */
const $ = (selector, root = document) => root.querySelector(selector);
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const escapeText = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]
  );
const sectionInfo = [
  ["map", "Карта команды", "map"],
  ["agents", "Агенты", "agents"],
  ["tasks", "Задачи", "tasks"],
  ["files", "Файлы", "files"],
  ["memory", "Память", "memory"],
  ["meetings", "Совещания", "meet"],
  ["log", "Журнал", "log"],
  ["connections", "Подключения", "plug"],
  ["members", "Участники", "agents"],
  ["settings", "Настройки", "settings"]
];
const initialAgents = [
  {
    id: "alex",
    name: "Алекс",
    role: "Руководитель",
    manager: null,
    color: "sand",
    x: 365,
    y: 232,
    description: "Собирает план, распределяет задачи и проверяет результат команды.",
    status: "ready",
    access: "Подтверждать внешние действия"
  },
  {
    id: "lyra",
    name: "Лира",
    role: "Аналитик",
    manager: "alex",
    color: "ice",
    x: 161,
    y: 116,
    description: "Разбирает источники, проверяет факты и выделяет важное для команды.",
    status: "ready",
    access: "Чтение выбранных источников"
  },
  {
    id: "nova",
    name: "Нова",
    role: "Разработчик",
    manager: "alex",
    color: "blue",
    x: 569,
    y: 130,
    description: "Пишет код и готовит изменения к проверке. Публикация — после подтверждения.",
    status: "ready",
    access: "Изменения в рабочей папке"
  },
  {
    id: "vega",
    name: "Вега",
    role: "Дизайнер",
    manager: "alex",
    color: "slate",
    x: 168,
    y: 363,
    description: "Прорабатывает интерфейсы и передаёт команде макеты и правила оформления.",
    status: "paused",
    access: "Изменения в рабочей папке"
  },
  {
    id: "orion",
    name: "Орион",
    role: "Проверяющий",
    manager: "alex",
    color: "sand",
    x: 565,
    y: 367,
    description: "Проверяет результат, воспроизводит ошибки и возвращает точные замечания.",
    status: "ready",
    access: "Чтение и запуск локальных проверок"
  },
  {
    id: "kai",
    name: "Кай",
    role: "Исследователь",
    manager: "lyra",
    color: "ice",
    x: 365,
    y: 22,
    description: "Ищет источники и передаёт аналитику материалы со ссылками.",
    status: "ready",
    access: "Поиск и чтение страниц"
  }
];
const initialTasks = [
  {
    id: "plan",
    title: "Собрать план запуска",
    agent: "alex",
    state: "review",
    note: "Пример результата, ожидающего проверки"
  },
  {
    id: "sources",
    title: "Сравнить рабочие пространства",
    agent: "lyra",
    state: "queued",
    note: "4 источника в примере"
  },
  {
    id: "code",
    title: "Подготовить экран проектов",
    agent: "nova",
    state: "queued",
    note: "После согласования макета"
  },
  {
    id: "design",
    title: "Уточнить состояния интерфейса",
    agent: "vega",
    state: "paused",
    note: "Приостановлено владельцем в примере"
  },
  {
    id: "test",
    title: "Проверить создание проекта",
    agent: "orion",
    state: "queued",
    note: "Зависит от задачи «Подготовить экран проектов»"
  }
];
let state;
let section = "map";
let variant = new URLSearchParams(location.search).get("variant") === "b" ? "b" : "a";
let selected = innerWidth > 650 ? "alex" : null;
let selectedEdge = null;
let inspectorTab = "overview";
let taskFilter = "all";
let zoom = 1,
  pan = { x: 0, y: 0 };
let filters = { report: true, message: true, handoff: true };
let drag = null;
let toastTimer;
let lastFocus;
const modal = $("#modal");
const statusNames = { ready: "Готов к работе", paused: "На паузе" };
const taskNames = {
  review: "На проверке",
  queued: "В очереди",
  paused: "На паузе",
  done: "Завершено"
};
const typeNames = { report: "Подчинение", message: "Сообщение", handoff: "Передача задачи" };
function initialize() {
  state = {
    agents: structuredClone(initialAgents),
    tasks: structuredClone(initialTasks),
    messages: [],
    memory: [
      {
        id: "m1",
        title: "Принципы интерфейса",
        text: "Сохраняем Orbit: светлая оболочка, понятные подписи, единые иконки. Каждый агент — одна планета.",
        author: "Александр"
      },
      {
        id: "m2",
        title: "Публикация результатов",
        text: "Внешние сообщения, публикация и изменения на сервере требуют разрешения владельца.",
        author: "Александр"
      }
    ],
    events: [
      { icon: "tasks", text: "Алекс подготовил план к проверке", time: "Пример события" },
      {
        icon: "link",
        text: "Нова передаёт задачу Ориону после готовности изменений",
        time: "Пример зависимости"
      },
      { icon: "pause", text: "Александр приостановил Вегу", time: "Пример действия владельца" }
    ],
    settings: { proactive: false, review: true, history: true }
  };
}
const agentById = (id) => state.agents.find((a) => a.id === id);
const agentName = (id) => agentById(id)?.name ?? "Не назначен";
function notify(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.hidden = true), 4200);
}
function event(text, name = "log") {
  state.events.unshift({ icon: name, text, time: "Только что · в этом макете" });
}
function setVariant(next) {
  variant = next;
  $("#app").dataset.variant = next;
  document.querySelectorAll("[data-variant]").forEach((el) => {
    if (el.tagName === "BUTTON")
      el.setAttribute("aria-pressed", String(el.dataset.variant === next));
  });
  const url = new URL(location.href);
  url.searchParams.set("variant", next);
  history.replaceState(null, "", url);
  fitMap();
}
function renderNavigation() {
  $("#navigation").innerHTML = sectionInfo
    .map(
      ([key, title, name], i) =>
        `${i === 7 ? '<div class="nav-divider"></div>' : ""}<button data-section="${key}" ${section === key ? 'aria-current="page"' : ""} title="${title}">${icon(name)}<span class="nav-label">${title}</span>${key === "agents" ? `<span class="nav-count">${state.agents.length}</span>` : key === "tasks" ? `<span class="nav-count">${state.tasks.filter((t) => t.state !== "done").length}</span>` : ""}</button>`
    )
    .join("");
  $("#section-title").textContent = sectionInfo.find(([key]) => key === section)[1];
}
function navigate(next) {
  section = next;
  selectedEdge = null;
  $(".navigation").classList.remove("open");
  render();
}
function edges() {
  return [
    ...state.agents
      .filter((a) => a.manager && agentById(a.manager))
      .map((a) => ({
        id: "r-" + a.id,
        from: a.manager,
        to: a.id,
        type: "report",
        description: `${agentName(a.manager)} распределяет задачи для ${a.name} и принимает результат.`
      })),
    ...(agentById("lyra") && agentById("nova")
      ? [
          {
            id: "message",
            from: "lyra",
            to: "nova",
            type: "message",
            description:
              "Лира передаёт Нове выводы по источникам. В реальной команде здесь будут сообщения с подтверждением записи."
          }
        ]
      : []),
    ...(agentById("nova") && agentById("orion")
      ? [
          {
            id: "handoff",
            from: "nova",
            to: "orion",
            type: "handoff",
            description:
              "После подготовки экрана проектов Орион получает задачу на проверку. Это зависимость задач, а не работающий сейчас процесс."
          }
        ]
      : [])
  ];
}
function render() {
  renderNavigation();
  const workspace = $("#workspace");
  if (section === "map") {
    workspace.innerHTML = `<div class="map-layout"><section class="map-region" aria-label="Карта агентов"><div class="map-toolbar"><p><strong>${state.agents.length} агентов</strong> в команде<br>Нажмите на планету или связь</p><div class="segmented" aria-label="Представление команды"><button aria-pressed="true" data-section="map">Карта</button><button aria-pressed="false" data-section="agents">Список</button></div></div><div class="map-tooltip">Пример команды · агенты не запущены</div><div class="map" id="map"><div class="star-field"></div><div class="map-world" id="world"></div></div><div class="map-footer"><div class="legend" aria-label="Типы связей">${Object.keys(
      typeNames
    )
      .map(
        (type) =>
          `<button class="${type}" data-filter="${type}" aria-pressed="${filters[type]}"><i></i>${typeNames[type]}</button>`
      )
      .join(
        ""
      )}</div><div class="map-tools"><button class="icon-button" data-action="zoom-out" aria-label="Уменьшить карту">−</button><span id="zoom-label">100%</span><button class="icon-button" data-action="zoom-in" aria-label="Увеличить карту">+</button><button class="icon-button fit" data-action="fit" aria-label="Показать всю команду">${icon("target")}</button></div></div><div class="map-hint">Перетаскивайте фон для перемещения карты</div></section><aside class="inspector ${!selected && !selectedEdge ? "hidden" : ""}" id="inspector" aria-label="Выбранный агент или связь"></aside></div>`;
    renderMap();
    renderInspector();
    bindMap();
    fitMap();
  } else workspace.innerHTML = renderSection();
  if (section !== "map") workspace.scrollTop = 0;
}
function renderMap() {
  const allEdges = edges();
  $("#world").innerHTML =
    `<svg viewBox="0 0 730 500" aria-hidden="true"><ellipse class="orbit-ring" cx="365" cy="250" rx="267" ry="197"/><ellipse class="orbit-ring" cx="365" cy="250" rx="166" ry="128"/>${allEdges
      .map((edge) => {
        const from = agentById(edge.from),
          to = agentById(edge.to);
        return `<path class="connection ${edge.type} ${!filters[edge.type] ? "faded" : ""} ${selectedEdge === edge.id ? "selected" : ""}" d="M${from.x} ${from.y - 10} Q${(from.x + to.x) / 2 + 18} ${(from.y + to.y) / 2 - 30} ${to.x} ${to.y - 10}"/>`;
      })
      .join("")}</svg>${allEdges
      .filter((e) => filters[e.type])
      .map((edge) => {
        const a = agentById(edge.from),
          b = agentById(edge.to);
        return `<button class="edge-button" data-edge="${edge.id}" style="left:${(a.x + b.x) / 2 - 4}px;top:${(a.y + b.y) / 2 - 38}px" aria-label="${typeNames[edge.type]}: ${escapeText(a.name)} — ${escapeText(b.name)}" aria-pressed="${selectedEdge === edge.id}">${icon(edge.type === "message" ? "chat" : edge.type === "handoff" ? "arrow" : "link")}</button>`;
      })
      .join(
        ""
      )}${state.agents.map((agent) => `<button class="planet-node ${agent.color} ${!agent.manager ? "chief" : ""} ${agent.status}" data-agent="${agent.id}" style="left:${agent.x}px;top:${agent.y}px" aria-label="${escapeText(agent.name)}, ${escapeText(agent.role)}, ${statusNames[agent.status]}" aria-pressed="${selected === agent.id}"><span class="planet-sphere"></span><span class="status-pin"></span><strong>${escapeText(agent.name)}</strong><small>${escapeText(agent.role)}</small></button>`).join("")}`;
  transformMap();
}
function transformMap() {
  const world = $("#world");
  if (world)
    world.style.transform = `translate(calc(-50% + ${pan.x}px),calc(-50% + ${pan.y}px)) scale(${zoom})`;
  if ($("#zoom-label")) $("#zoom-label").textContent = Math.round(zoom * 100) + "%";
}
function fitMap() {
  const map = $("#map");
  if (!map) return;
  const rect = map.getBoundingClientRect();
  const panel = variant === "b" && innerWidth > 650 && (selected || selectedEdge) ? 300 : 0;
  zoom = Math.max(0.4, Math.min(1.12, (rect.width - panel - 10) / 730, (rect.height - 38) / 500));
  pan = { x: 0, y: 0 };
  map.style.setProperty("--map-fit", zoom);
  transformMap();
}
function bindMap() {
  const map = $("#map");
  map.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    drag = { x: e.clientX, y: e.clientY, origin: { ...pan }, moved: false };
    map.setPointerCapture(e.pointerId);
  });
  map.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    drag.moved ||= Math.abs(dx) + Math.abs(dy) > 4;
    pan = { x: drag.origin.x + dx, y: drag.origin.y + dy };
    transformMap();
  });
  const stop = () => {
    drag = null;
  };
  map.addEventListener("pointerup", stop);
  map.addEventListener("pointercancel", stop);
  map.addEventListener("lostpointercapture", stop);
}
function selectAgent(id) {
  selected = id;
  selectedEdge = null;
  inspectorTab = "overview";
  if (section !== "map") {
    section = "map";
    render();
  } else {
    renderMap();
    renderInspector();
  }
  requestAnimationFrame(fitMap);
  if (innerWidth <= 650) setTimeout(() => $("#inspector .icon-button")?.focus(), 0);
}
function renderInspector() {
  const inspector = $("#inspector");
  if (!inspector) return;
  inspector.classList.toggle("hidden", !selected && !selectedEdge);
  const edge = edges().find((e) => e.id === selectedEdge);
  if (edge) {
    inspector.innerHTML = `<div class="inspector-top">Связь агентов<button class="icon-button" data-action="close-inspector" aria-label="Закрыть карточку">${icon("close")}</button></div><div class="inspector-content"><span class="connection-type">${typeNames[edge.type]}</span><div class="endpoints">${escapeText(agentName(edge.from))}${icon("arrow")}${escapeText(agentName(edge.to))}</div><p class="connection-summary">${escapeText(edge.description)}</p><button class="button subtle" data-action="edge-detail">${icon(edge.type === "message" ? "chat" : "tasks")}${edge.type === "message" ? "Открыть сообщения" : "Открыть задачи"}</button><p class="notice">В макете показан пример связи. На рабочей карте взаимодействия будут браться из задач и журнала команды.</p></div>`;
    return;
  }
  const agent = agentById(selected);
  if (!agent) {
    inspector.classList.add("hidden");
    return;
  }
  const tasks = state.tasks.filter((t) => t.agent === agent.id && t.state !== "done");
  const children = state.agents.filter((a) => a.manager === agent.id);
  inspector.innerHTML = `<div class="inspector-top">Агент команды<button class="icon-button" data-action="close-inspector" aria-label="Закрыть карточку">${icon("close")}</button></div><div class="profile"><div class="profile-planet ${agent.color}"></div><h2>${escapeText(agent.name)}</h2><p class="role">${escapeText(agent.role)}</p><span class="status ${agent.status === "paused" ? "paused" : ""}">${statusNames[agent.status]}</span><p class="profile-description">${escapeText(agent.description)}</p></div><div class="inspector-tabs" role="tablist" aria-label="Карточка агента">${[
    ["overview", "Обзор"],
    ["tasks", "Задачи"],
    ["messages", "Сообщения"]
  ]
    .map(
      ([key, title]) =>
        `<button role="tab" id="tab-${key}" tabindex="${inspectorTab === key ? 0 : -1}" aria-controls="agent-panel" aria-selected="${inspectorTab === key}" data-inspector-tab="${key}">${title}</button>`
    )
    .join(
      ""
    )}</div><div class="inspector-content" id="agent-panel" role="tabpanel" aria-labelledby="tab-${inspectorTab}">${
    inspectorTab === "overview"
      ? `<div class="detail-row"><div class="field-label">${agent.manager ? "Руководитель" : "Подчинение"}</div><div class="person-line">${agent.manager ? `<span class="mini-planet"></span><button class="inline-link" data-agent="${agent.manager}">${escapeText(agentName(agent.manager))}</button>` : "Напрямую владельцу"}</div></div>${children.length ? `<div class="detail-row"><div class="field-label">Его команда</div>${children.map((a) => `<button class="inline-link" data-agent="${a.id}">${escapeText(a.name)}</button>`).join(" · ")}</div>` : ""}<div class="detail-row"><div class="field-label">Разрешения</div><div class="person-line">${icon("shield")}${escapeText(agent.access)}</div></div><div class="field-label">Ближайшая задача</div>${tasks.length ? taskSnippet(tasks[0]) : '<p class="bottom-note">Задач пока нет. Назначьте агенту первую.</p>'}<button class="inline-link" data-inspector-tab="tasks">Все задачи${icon("arrow")}</button>`
      : inspectorTab === "tasks"
        ? `${tasks.length ? tasks.map(taskSnippet).join("") : '<p class="bottom-note">У агента пока нет открытых задач.</p>'}<button class="button subtle" data-action="create-task" data-task-agent="${agent.id}">${icon("plus")}Назначить задачу</button>`
        : `<div class="chat-log">${
            state.messages
              .filter((m) => m.agent === agent.id)
              .map(
                (m) =>
                  `<div class="chat-bubble">${escapeText(m.text)}<small>Вы · сообщение в макете</small></div>`
              )
              .join("") ||
            '<p class="bottom-note">Здесь можно написать этому агенту. В макете сообщение сохраняется только до обновления страницы.</p>'
          }</div><form class="message-form" id="message-form"><textarea name="message" aria-label="Сообщение агенту" placeholder="Написать агенту…" maxlength="2000" required></textarea><button class="icon-button" aria-label="Сохранить сообщение в макете">${icon("arrow")}</button></form>`
  }<div class="inspector-actions"><button class="button subtle" data-action="edit-agent">${icon("settings")}Настроить</button><button class="button subtle" data-action="pause-agent">${icon(agent.status === "paused" ? "play" : "pause")}${agent.status === "paused" ? "Продолжить" : "Пауза"}</button><button class="button danger" data-action="delete-agent">${icon("trash")}Удалить агента</button></div></div>`;
}
function taskSnippet(task) {
  return `<div class="task-snippet">${escapeText(task.title)}<small>${taskNames[task.state]} · ${escapeText(task.note)}</small></div>`;
}
function pageHeading(title, description, button = "") {
  return `<div class="content-heading"><div><h2>${title}</h2><p>${description}</p></div>${button}</div>`;
}
function empty(name, title, description, action = "", button = "") {
  return `<div class="empty">${icon(name)}<h3>${title}</h3><p>${description}</p>${action ? `<button class="button" data-action="${action}">${icon("plus")}${button}</button>` : ""}</div>`;
}
function renderSection() {
  let body = "";
  if (section === "agents")
    body =
      pageHeading(
        "Ваша команда",
        "Каждый агент отвечает за свою часть работы. Выберите агента, чтобы открыть его задачи и сообщения."
      ) +
      `<label class="search-field">${icon("search")}<input id="agent-search" type="search" placeholder="Найти агента" aria-label="Найти агента"></label><div class="agent-list" id="agent-list">${agentRows(state.agents)}</div>`;
  if (section === "tasks")
    body =
      pageHeading(
        "Общий план",
        "Задачи команды, ответственные и результат проверки. Работа не запускается из макета.",
        `<button class="button" data-action="create-task">${icon("plus")}Новая задача</button>`
      ) +
      `<div class="filter-row" aria-label="Состояние задач">${[
        ["all", "Все"],
        ["queued", "В очереди"],
        ["review", "На проверке"],
        ["done", "Завершённые"]
      ]
        .map(
          ([key, label]) =>
            `<button data-task-filter="${key}" aria-pressed="${taskFilter === key}">${label}</button>`
        )
        .join(
          ""
        )}<button data-action="schedule">${icon("log")} Расписание</button></div>${taskTable()}`;
  if (section === "files")
    body =
      pageHeading(
        "Файлы команды",
        "Общие материалы и результаты работы. Сохранение файла и его проверка отображаются отдельно."
      ) +
      `<div class="file-row">${icon("files")}<div>План запуска.txt<small>Демонстрационный файл · Алекс · ожидает проверки</small></div><button class="button subtle" data-action="open-file">Открыть</button><button class="icon-button" data-action="download-file" aria-label="Скачать пример плана">${icon("down")}</button></div><p class="notice">Это пример организации файлов. Рабочий раздел будет показывать только доступные вам артефакты команды, с источником и состоянием проверки.</p>`;
  if (section === "memory")
    body =
      pageHeading(
        "Общая память",
        "Договорённости, которые доступны команде. Личные заметки агента остаются в его собственном контексте.",
        `<button class="button" data-action="create-memory">${icon("plus")}Добавить</button>`
      ) +
      state.memory
        .map(
          (m) =>
            `<article class="memory-entry"><h3>${escapeText(m.title)}</h3><p>${escapeText(m.text)}</p><div class="entry-meta"><span>${escapeText(m.author)}</span><span>Вся команда</span><button class="inline-link" data-delete-memory="${m.id}">Удалить заметку</button></div></article>`
        )
        .join("");
  if (section === "meetings")
    body =
      pageHeading(
        "Совещания",
        "Соберите агентов, задайте вопрос и получите общее решение с ответственными."
      ) +
      empty(
        "meet",
        "Обсудите задачу вместе",
        "Выберите участников и тему. Обсуждение и итог останутся в истории команды.",
        "create-meeting",
        "Собрать совещание"
      );
  if (section === "log")
    body =
      pageHeading(
        "История взаимодействий",
        "Что изменилось, кто передал задачу и какое действие ждёт решения владельца."
      ) +
      state.events
        .map(
          (e) =>
            `<article class="event"><span>${icon(e.icon)}</span><div><p>${escapeText(e.text)}</p><small>${escapeText(e.time)}</small></div></article>`
        )
        .join("");
  if (section === "connections")
    body =
      pageHeading(
        "Среда и подключения",
        "Компьютеры, браузер и сервисы команды. Подключение устройства не выдаёт агентам доступ автоматически."
      ) +
      empty(
        "plug",
        "Подключите рабочую среду",
        "Сначала выберите устройство или сервис. Затем определите, каким агентам и для каких действий он доступен.",
        "connect",
        "Добавить подключение"
      );
  if (section === "members")
    body =
      pageHeading(
        "Люди в команде",
        "Участники пространства и их права. Люди и агенты управляются отдельно.",
        `<button class="button" data-action="invite">${icon("plus")}Пригласить</button>`
      ) +
      `<div class="agent-row"><span class="owner-avatar">А</span><div class="agent-row-info"><strong>Александр</strong><small>Ваш аккаунт · пример</small></div><span class="agent-row-role">Владелец</span></div><div class="agent-row"><span class="owner-avatar">Д</span><div class="agent-row-info"><strong>Джалиль</strong><small>Участник · пример</small></div><span class="agent-row-role">Редактор</span><button class="icon-button" data-action="member-settings" aria-label="Изменить права участника">${icon("settings")}</button></div>`;
  if (section === "settings")
    body =
      pageHeading(
        "Правила команды",
        "Общие разрешения задают верхнюю границу. Каждый агент может иметь более строгие ограничения."
      ) +
      `<div class="settings-grid"><label class="setting"><span><strong>Уровень автономности</strong><p>Какие решения команда может принимать самостоятельно.</p></span><select aria-label="Уровень автономности"><option>С подтверждением</option><option>В рабочей папке</option><option>Только чтение</option></select></label>${[
        ["review", "Проверять результат", "Руководитель проверяет задачу перед завершением."],
        [
          "proactive",
          "Разрешить инициативу",
          "Агенты могут предлагать задачи. Внешние действия по-прежнему требуют разрешений."
        ],
        [
          "history",
          "Сохранять историю",
          "Решения, передачи задач и изменения состава остаются в журнале."
        ]
      ]
        .map(
          ([key, title, description]) =>
            `<label class="setting"><span><strong>${title}</strong><p>${description}</p></span><input type="checkbox" class="toggle" data-setting="${key}" ${state.settings[key] ? "checked" : ""} aria-label="${title}"></label>`
        )
        .join(
          ""
        )}<div class="setting"><span><strong>Управление структурой</strong><p>Иерархия, роли и замена агентов при удалении.</p></span><button class="button subtle" data-section="agents">Агенты</button></div></div><p class="notice">Настройки этого макета не меняют реальные разрешения. В приложении каждое изменение будет проверяться сервером.</p>`;
  return `<section class="content-page">${body}</section>`;
}
function agentRows(agents) {
  return agents.length
    ? agents
        .map(
          (a) =>
            `<button class="agent-row" data-agent="${a.id}"><span class="profile-planet ${a.color}"></span><span class="agent-row-info"><strong>${escapeText(a.name)}</strong><small>${a.manager ? "Руководитель: " + escapeText(agentName(a.manager)) : "Напрямую владельцу"}</small></span><span class="agent-row-role">${escapeText(a.role)}</span><span class="status ${a.status === "paused" ? "paused" : ""}">${statusNames[a.status]}</span>${icon("arrow")}</button>`
        )
        .join("")
    : '<p class="description">Агентов с таким именем нет.</p>';
}
function taskTable() {
  const tasks = state.tasks.filter((t) => taskFilter === "all" || t.state === taskFilter);
  return tasks.length
    ? `<table class="task-table"><thead><tr><th>Задача</th><th>Ответственный</th><th>Состояние</th><th><span class="hidden">Действия</span></th></tr></thead><tbody>${tasks.map((t) => `<tr><td class="task-title">${escapeText(t.title)}<small>${escapeText(t.note)}</small></td><td><button class="inline-link" data-agent="${t.agent}">${escapeText(agentName(t.agent))}</button></td><td class="plain-status">${taskNames[t.state]}</td><td><div class="row-actions">${t.state === "review" ? `<button class="icon-button" data-accept-task="${t.id}" aria-label="Принять задачу ${escapeText(t.title)}">${icon("check")}</button>` : ""}<button class="icon-button" data-task-detail="${t.id}" aria-label="Открыть задачу ${escapeText(t.title)}">${icon("arrow")}</button></div></td></tr>`).join("")}</tbody></table>`
    : empty("tasks", "Задач пока нет", "Добавьте задачу или выберите другое состояние в фильтре.");
}
function openDialog(title, body, footer = "", formId = "") {
  lastFocus = document.activeElement;
  modal.innerHTML = `${formId ? `<form id="${formId}">` : ""}<div class="dialog-header"><h2 id="dialog-title">${title}</h2><button class="icon-button" type="button" data-action="close-modal" aria-label="Закрыть окно">${icon("close")}</button></div><div class="dialog-body">${body}<div class="error" role="alert" id="form-error"></div></div><div class="dialog-footer"><button type="button" class="button" data-action="close-modal">${footer ? "Отмена" : "Понятно"}</button>${footer}</div>${formId ? "</form>" : ""}`;
  modal.showModal();
}
modal.addEventListener("close", () => lastFocus?.isConnected && lastFocus.focus());
modal.addEventListener("click", (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      modal.close();
  }
});
function agentDialog(edit = false) {
  const a = edit ? agentById(selected) : null;
  openDialog(
    edit ? "Настроить агента" : "Новый агент",
    `<p>${edit ? "Имя, роль и руководитель агента." : "Один агент — одна роль. Руководитель будет распределять задачи и принимать результат."}</p><label class="form-label" for="agent-name">Имя</label><input id="agent-name" name="name" class="form-input" placeholder="Например, Сириус" maxlength="60" required value="${escapeText(a?.name ?? "")}"><label class="form-label" for="agent-role">За что отвечает</label><input id="agent-role" name="role" class="form-input" placeholder="Например, исследование рынка" maxlength="120" required value="${escapeText(a?.role ?? "")}"><label class="form-label" for="agent-manager">Руководитель</label><select id="agent-manager" name="manager" class="form-input"><option value="">Напрямую владельцу</option>${state.agents
      .filter((x) => x.id !== a?.id && !isDescendant(x.id, a?.id))
      .map(
        (x) =>
          `<option value="${x.id}" ${x.id === (a?.manager ?? (!edit ? "alex" : null)) ? "selected" : ""}>${escapeText(x.name)} · ${escapeText(x.role)}</option>`
      )
      .join(
        ""
      )}</select><label class="form-label" for="agent-access">Разрешения</label><select id="agent-access" name="access" class="form-input">${["Подтверждать внешние действия", "Чтение выбранных источников", "Изменения в рабочей папке"].map((v) => `<option ${v === a?.access ? "selected" : ""}>${v}</option>`).join("")}</select><p class="bottom-note">В макете создаётся только карточка. Модель и устройства не запускаются.</p>`,
    `<button class="button primary" type="submit">${edit ? "Сохранить" : "Создать агента"}</button>`,
    "agent-form"
  );
  modal.dataset.edit = edit ? a.id : "";
}
function isDescendant(id, parent) {
  if (!parent) return false;
  const seen = new Set();
  let a = agentById(id);
  while (a?.manager && !seen.has(a.id)) {
    if (a.manager === parent) return true;
    seen.add(a.id);
    a = agentById(a.manager);
  }
  return false;
}
function deleteAgent() {
  const a = agentById(selected);
  if (!a) return;
  const tasks = state.tasks.filter((t) => t.agent === a.id && t.state !== "done");
  const children = state.agents.filter((x) => x.manager === a.id);
  const replacements = state.agents.filter((x) => x.id !== a.id);
  openDialog(
    "Удалить агента?",
    `<p><strong>${escapeText(a.name)}</strong> исчезнет с карты. История и общая память сохранятся.</p>${tasks.length || children.length ? `<p>Открытых задач: ${tasks.length}. Подчинённых агентов: ${children.length}. Выберите, кому их передать.</p><label class="form-label" for="replacement">Кто заменит агента</label><select id="replacement" name="replacement" class="form-input"><option value="">Выберите замену</option>${replacements.map((x) => `<option value="${x.id}">${escapeText(x.name)}</option>`).join("")}</select><p>Заменяющий агент займёт место ${escapeText(a.name)} в иерархии.</p>` : "<p>У агента нет открытых задач и подчинённых.</p>"}`,
    `<button class="button danger-fill" type="submit">Удалить агента</button>`,
    "delete-form"
  );
  modal.dataset.agent = a.id;
}
function createTask(agent) {
  openDialog(
    "Новая задача",
    `<label class="form-label" for="task-title">Что нужно сделать</label><textarea class="form-input" id="task-title" name="title" placeholder="Опишите конкретный результат" maxlength="240" required></textarea><label class="form-label" for="task-agent">Ответственный</label><select class="form-input" name="agent" id="task-agent">${state.agents.map((a) => `<option value="${a.id}" ${a.id === agent ? "selected" : ""}>${escapeText(a.name)} · ${escapeText(a.role)}</option>`).join("")}</select><p>Задача появится в примере плана. Исполнение модели не запускается.</p>`,
    `<button class="button primary" type="submit">Добавить задачу</button>`,
    "task-form"
  );
}
function closeInspector() {
  const previous = selected;
  selected = null;
  selectedEdge = null;
  renderMap();
  renderInspector();
  requestAnimationFrame(fitMap);
  if (previous) $(`[data-agent="${previous}"]`)?.focus();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.variant) {
    setVariant(b.dataset.variant);
    return;
  }
  if (b.dataset.section) {
    navigate(b.dataset.section);
    return;
  }
  if (b.dataset.agent) {
    selectAgent(b.dataset.agent);
    return;
  }
  if (b.dataset.edge) {
    selected = null;
    selectedEdge = b.dataset.edge;
    renderMap();
    renderInspector();
    return;
  }
  if (b.dataset.filter) {
    filters[b.dataset.filter] = !filters[b.dataset.filter];
    b.setAttribute("aria-pressed", String(filters[b.dataset.filter]));
    renderMap();
    return;
  }
  if (b.dataset.inspectorTab) {
    inspectorTab = b.dataset.inspectorTab;
    renderInspector();
    return;
  }
  if (b.dataset.taskFilter) {
    taskFilter = b.dataset.taskFilter;
    render();
    return;
  }
  if (b.dataset.acceptTask) {
    const task = state.tasks.find((t) => t.id === b.dataset.acceptTask);
    task.state = "done";
    event(`Вы приняли задачу «${task.title}»`, "check");
    render();
    notify("Результат принят в макете");
    return;
  }
  if (b.dataset.taskDetail) {
    const task = state.tasks.find((t) => t.id === b.dataset.taskDetail);
    openDialog(
      escapeText(task.title),
      `<p>Ответственный: ${escapeText(agentName(task.agent))}</p><p>Состояние: ${taskNames[task.state]}</p><p>${escapeText(task.note)}</p><p class="notice">Это пример задачи, реальный агент не запущен.</p>`
    );
    return;
  }
  if (b.dataset.deleteMemory) {
    state.memory = state.memory.filter((m) => m.id !== b.dataset.deleteMemory);
    event("Удалена заметка из общей памяти", "memory");
    render();
    notify("Заметка удалена из макета");
    return;
  }
  const action = b.dataset.action;
  if (action === "close-modal") {
    modal.close();
    return;
  }
  if (action === "create-agent") {
    agentDialog();
    return;
  }
  if (action === "edit-agent") {
    agentDialog(true);
    return;
  }
  if (action === "delete-agent") {
    deleteAgent();
    return;
  }
  if (action === "pause-agent") {
    const a = agentById(selected);
    a.status = a.status === "paused" ? "ready" : "paused";
    event(`${a.name}: ${statusNames[a.status].toLowerCase()}`, "pause");
    renderMap();
    renderInspector();
    notify("Состояние изменено в макете");
    return;
  }
  if (action === "create-task") {
    createTask(b.dataset.taskAgent);
    return;
  }
  if (action === "close-inspector") {
    closeInspector();
    return;
  }
  if (action === "menu") {
    $(".navigation").classList.toggle("open");
    return;
  }
  if (action === "fit") {
    fitMap();
    return;
  }
  if (action === "zoom-in" || action === "zoom-out") {
    zoom = Math.max(0.35, Math.min(2, zoom * (action === "zoom-in" ? 1.15 : 1 / 1.15)));
    transformMap();
    return;
  }
  if (action === "edge-detail") {
    const edge = edges().find((x) => x.id === selectedEdge);
    if (edge.type === "message") {
      selectAgent(edge.to);
      inspectorTab = "messages";
      renderInspector();
    } else navigate("tasks");
    return;
  }
  if (action === "reset") {
    initialize();
    selected = innerWidth > 650 ? "alex" : null;
    selectedEdge = null;
    section = "map";
    render();
    notify("Пример команды восстановлен");
    return;
  }
  if (action === "team") {
    openDialog(
      "Команда запуска",
      "<p>В этом макете одна демонстрационная команда. В приложении здесь будет выбор доступной команды и создание новой.</p>"
    );
    return;
  }
  if (action === "create-memory") {
    openDialog(
      "Добавить в память",
      '<label class="form-label" for="memory-title">Название</label><input id="memory-title" name="title" class="form-input" required maxlength="120"><label class="form-label" for="memory-text">Что команда должна помнить</label><textarea id="memory-text" name="text" class="form-input" rows="4" required maxlength="2000"></textarea>',
      `<button class="button primary" type="submit">Сохранить</button>`,
      "memory-form"
    );
    return;
  }
  if (action === "open-file") {
    openDialog(
      "План запуска.txt",
      '<p>Демонстрационный документ</p><ol class="description"><li>Согласовать структуру команды.</li><li>Распределить задачи и разрешения.</li><li>Проверить результаты перед публикацией.</li></ol><p>Автор: Алекс · ожидает проверки владельцем.</p>'
    );
    return;
  }
  if (action === "download-file") {
    const url = URL.createObjectURL(
      new Blob(
        [
          "Пример плана Stars\n\n1. Согласовать структуру команды.\n2. Распределить задачи и разрешения.\n3. Проверить результаты перед публикацией.\n\nДемонстрационный файл, не результат реального запуска."
        ],
        { type: "text/plain;charset=utf-8" }
      )
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "Stars — пример плана.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const dialogs = {
    schedule: [
      "Расписание задач",
      "Настройка события, даты или повторения будет использовать существующий планировщик Stars. Макет не создаёт фоновые задания."
    ],
    connect: [
      "Подключение рабочей среды",
      "В рабочем интерфейсе здесь будут компьютер пользователя, браузер и интеграции, доступные текущей команде. Подключение и выдача разрешений — отдельные действия."
    ],
    invite: [
      "Пригласить участника",
      "В рабочем интерфейсе вы выберете роль и получите приглашение. Макет не отправляет сообщения и не создаёт действительных ссылок."
    ],
    "member-settings": [
      "Права участника",
      "Джалиль — редактор в этом примере. Управление доступом будет использовать существующие серверные роли."
    ]
  };
  if (dialogs[action]) {
    openDialog(dialogs[action][0], `<p>${dialogs[action][1]}</p>`);
    return;
  }
  if (action === "create-meeting") {
    openDialog(
      "Собрать совещание",
      '<label class="form-label" for="meeting-topic">Тема</label><input class="form-input" id="meeting-topic" name="topic" required maxlength="160" placeholder="Какую задачу нужно обсудить?"><label class="form-label">Участники</label>' +
        state.agents
          .map(
            (a) =>
              `<label class="description" style="display:block"><input type="checkbox" name="participants" value="${a.id}"> ${escapeText(a.name)} · ${escapeText(a.role)}</label>`
          )
          .join("") +
        "<p>В макете сохраняется только план встречи. Модель и голосовая связь не запускаются.</p>",
      `<button class="button primary" type="submit">Сохранить план</button>`,
      "meeting-form"
    );
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "agent-search") {
    const q = e.target.value.toLocaleLowerCase("ru");
    $("#agent-list").innerHTML = agentRows(
      state.agents.filter((a) => (a.name + " " + a.role).toLocaleLowerCase("ru").includes(q))
    );
  }
});
document.addEventListener("change", (e) => {
  if (e.target.dataset.setting) {
    state.settings[e.target.dataset.setting] = e.target.checked;
    notify("Настройка изменена только в макете");
  } else if (e.target.getAttribute("aria-label") === "Уровень автономности")
    notify("Уровень выбран только в макете");
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  const data = new FormData(form);
  const error = (message) => ($("#form-error").textContent = message);
  if (form.id === "agent-form") {
    const name = String(data.get("name")).trim(),
      role = String(data.get("role")).trim();
    if (!name || !role) {
      error("Укажите имя и роль агента.");
      return;
    }
    if (
      state.agents.some(
        (a) =>
          a.name.toLocaleLowerCase("ru") === name.toLocaleLowerCase("ru") &&
          a.id !== modal.dataset.edit
      )
    ) {
      error("Такое имя уже есть. Укажите другое, чтобы не путать агентов.");
      return;
    }
    let a = agentById(modal.dataset.edit);
    if (a) {
      Object.assign(a, {
        name,
        role,
        manager: data.get("manager") || null,
        access: data.get("access")
      });
      event(`Обновлена карточка агента ${name}`, "settings");
    } else {
      const n = state.agents.length;
      const angle = n * 2.39996;
      a = {
        id: crypto.randomUUID(),
        name,
        role,
        manager: data.get("manager") || null,
        access: data.get("access"),
        description: role,
        status: "ready",
        color: "ice",
        x: 365 + Math.cos(angle) * 245,
        y: 250 + Math.sin(angle) * 175
      };
      state.agents.push(a);
      event(`Создан агент ${name}`, "agents");
    }
    modal.close();
    selectAgent(a.id);
    renderNavigation();
    notify("Карточка агента сохранена в макете");
  }
  if (form.id === "delete-form") {
    const a = agentById(modal.dataset.agent);
    const replacement = String(data.get("replacement") || "");
    const hasWork =
      state.tasks.some((t) => t.agent === a.id && t.state !== "done") ||
      state.agents.some((x) => x.manager === a.id);
    if (hasWork && !replacement) {
      error("Выберите агента для передачи задач и подчинённых.");
      return;
    }
    state.tasks.forEach((t) => {
      if (t.agent === a.id && t.state !== "done") t.agent = replacement;
    });
    if (replacement) {
      const next = agentById(replacement);
      next.manager = a.manager === replacement ? null : a.manager;
    }
    state.agents.forEach((x) => {
      if (x.manager === a.id && x.id !== replacement) x.manager = replacement || null;
    });
    state.agents = state.agents.filter((x) => x.id !== a.id);
    event(`Агент ${a.name} удалён из команды. История сохранена.`, "trash");
    selected = null;
    selectedEdge = null;
    modal.close();
    render();
    notify("Агент удалён из макета. История сохранена");
  }
  if (form.id === "task-form") {
    const title = String(data.get("title")).trim();
    if (!title) {
      error("Опишите результат задачи.");
      return;
    }
    state.tasks.push({
      id: crypto.randomUUID(),
      title,
      agent: String(data.get("agent")),
      state: "queued",
      note: "Создано в макете · исполнение не запущено"
    });
    event(`Добавлена задача «${title}»`, "tasks");
    modal.close();
    render();
    notify("Задача добавлена в пример плана");
  }
  if (form.id === "message-form") {
    const text = String(data.get("message")).trim();
    if (!text) return;
    state.messages.push({ agent: selected, text });
    event(`Сохранено сообщение агенту ${agentName(selected)}`, "chat");
    renderInspector();
    $("#message-form textarea").focus();
    notify("Сообщение сохранено в макете · агент не запущен");
  }
  if (form.id === "memory-form") {
    const title = String(data.get("title")).trim(),
      text = String(data.get("text")).trim();
    if (!title || !text) {
      error("Заполните название и текст.");
      return;
    }
    state.memory.push({ id: crypto.randomUUID(), title, text, author: "Александр" });
    event("Добавлена общая заметка: " + title, "memory");
    modal.close();
    render();
    notify("Заметка сохранена в макете");
  }
  if (form.id === "meeting-form") {
    const topic = String(data.get("topic")).trim(),
      participants = data.getAll("participants");
    if (!topic || !participants.length) {
      error("Укажите тему и выберите хотя бы одного агента.");
      return;
    }
    event(
      `Подготовлен план совещания «${topic}». Участники: ${participants.map(agentName).join(", ")}`,
      "meet"
    );
    modal.close();
    navigate("log");
    notify("План встречи сохранён в макете");
  }
});
document.addEventListener("keydown", (e) => {
  if (
    e.target.matches("[data-inspector-tab][role=tab]") &&
    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)
  ) {
    e.preventDefault();
    const tabs = ["overview", "tasks", "messages"];
    const current = tabs.indexOf(e.target.dataset.inspectorTab);
    inspectorTab =
      e.key === "Home"
        ? tabs[0]
        : e.key === "End"
          ? tabs[2]
          : tabs[(current + (e.key === "ArrowRight" ? 1 : 2)) % 3];
    renderInspector();
    $(`#tab-${inspectorTab}`).focus();
  }
  if (e.key === "Escape" && !modal.open) {
    $(".navigation").classList.remove("open");
    if (section === "map") closeInspector();
  }
});
window.addEventListener("resize", () => {
  if (section === "map") fitMap();
});
initialize();
render();
setVariant(variant);
