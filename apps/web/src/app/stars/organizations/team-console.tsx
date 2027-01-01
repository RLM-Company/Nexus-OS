"use client";

import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent
} from "react";
import type {
  AutonomyLevel,
  OrganizationCanvas,
  OrganizationCanvasView,
  OrganizationAgentAppearance,
  OrganizationMessagePage,
  OrganizationTaskPlanPage,
  StarsOrganization,
  StarsOrganizationInput
} from "@cosmora/contracts";
import { Face, Wardrobe, Welcome, looks, type Look } from "./cosmos";
import { Stardust } from "./stardust";
import { WorkspaceIcon, type IconName } from "../../workspace-icons";
import { membershipRequest, MemberRequestError } from "./organization-members";
import type { AssignmentView } from "./organization-editor";
import {
  teamPlanets,
  reportingEdges,
  quickAgent,
  copyAgent,
  retireAgent,
  permissionLabels,
  levelNumber,
  type TeamPlanet
} from "./team-graph";
import { AgentControls } from "./agent-controls";
import { AgentHistory } from "./agent-history";
import { OrganizationInitiatives } from "./organization-initiatives";
import { defaultAgentCommunication } from "./agent-communication";
import { OrganizationMemory } from "./organization-memory";
import { TeamChat, type ChatRoom } from "./team-chat";
import { Preferences } from "./orbit-preferences";
import styles from "./team-console.module.css";

type Section =
  | "map"
  | "agents"
  | "chat"
  | "tasks"
  | "files"
  | "memory"
  | "meetings"
  | "log"
  | "connections"
  | "members"
  | "settings";
type View = StarsOrganization & { assignments: AssignmentView[] };
const sections: Array<[Section, string, IconName]> = [
  ["map", "Карта команды", "multi-agent"],
  ["agents", "Агенты", "owner"],
  ["chat", "Чат", "chats"],
  ["tasks", "Задачи", "check"],
  ["files", "Файлы", "files"],
  ["memory", "Память", "skills"],
  ["meetings", "Совещания", "video"],
  ["log", "Журнал", "repeat"],
  ["connections", "Подключения", "apps"],
  ["members", "Участники и приглашения", "owner"],
  ["settings", "Настройки", "settings"]
];
const emptyCanvas: OrganizationCanvas = { nodes: [], edges: [], viewport: { zoom: 1, x: 0, y: 0 } };
const field = (data: FormData, key: string) => {
  const value = data.get(key);
  return typeof value === "string" ? value : "";
};
const bounds = (n: number) => Math.round(Math.max(-10000, Math.min(10000, n)) * 100) / 100;
type Edge = { id: string; from: string; to: string; kind: string; label: string };
const edgeNames: Record<string, string> = {
  report: "Подчинение",
  collaboration: "Сотрудничество",
  dependency: "Связь задач",
  chat: "Чат",
  satellite: "Субагент"
};
function Permission({
  value,
  onChange,
  label = "Уровень разрешений"
}: {
  value: AutonomyLevel;
  onChange: (level: AutonomyLevel) => void;
  label?: string;
}) {
  return (
    <label className="permission-control">
      <span>
        {label}
        <strong>{value}</strong>
      </span>
      <input
        aria-label={label}
        type="range"
        min="0"
        max="6"
        step="1"
        value={levelNumber(value)}
        aria-valuetext={permissionLabels[levelNumber(value)]}
        onChange={(e) => onChange(("A" + e.target.value) as AutonomyLevel)}
      />
      <small>
        {permissionLabels[levelNumber(value)]}. Доступ к устройствам и сервисам задаётся отдельно.
      </small>
    </label>
  );
}
export function TeamConsole({
  organization,
  draft,
  onChange,
  onSave,
  onReload,
  onDirectory,
  onAccessLost,
  onHome,
  busy,
  dirty,
  mustRefresh,
  issue,
  receipt,
  children,
  panels
}: {
  children?: ReactNode;
  organization: View;
  draft: StarsOrganizationInput;
  onChange: (next: StarsOrganizationInput) => void;
  onSave: (next: StarsOrganizationInput) => void;
  onReload: () => void;
  onDirectory: () => void;
  onAccessLost: () => void;
  onHome?: () => void;
  busy: boolean;
  dirty: boolean;
  mustRefresh: boolean;
  issue: string;
  receipt: string;
  panels: Partial<Record<Section | "advanced", ReactNode>> & {
    schedule?: (open: boolean) => ReactNode;
  };
}) {
  const [section, setSection] = useState<Section>("map");
  const [visited, setVisited] = useState<Section[]>(["map"]);
  const [canvas, setCanvas] = useState<OrganizationCanvas>(structuredClone(emptyCanvas));
  const [canvasVersion, setCanvasVersion] = useState(0);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [mapDirty, setMapDirty] = useState(false);
  const [mapBusy, setMapBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [mapIssue, setMapIssue] = useState("");
  const [selected, setSelected] = useState("");
  const [historyAgent, setHistoryAgent] = useState("");
  const [selectedEdge, setSelectedEdge] = useState("");
  const [inspectorTab, setInspectorTab] = useState<
    "overview" | "chat" | "tasks" | "prefs" | "memory"
  >("overview");
  const [room, setRoom] = useState<ChatRoom>({ kind: "all" });
  const [menu, setMenu] = useState(false);
  const [mode, setMode] = useState<"move" | "connect">("move");
  const [linkStart, setLinkStart] = useState("");
  const [edgeFrom, setEdgeFrom] = useState("");
  const [edgeTo, setEdgeTo] = useState("");
  const [formMode, setFormMode] = useState<"create" | "edit" | "delete" | "edge" | null>(null);
  const [formError, setFormError] = useState("");
  const [level, setLevel] = useState<AutonomyLevel>("A2");
  const [motion, setMotion] = useState(true);
  const [activity, setActivity] = useState<{ from: string; to: string; key: number } | null>(null);
  const [messages, setMessages] = useState<OrganizationMessagePage>({
    items: [],
    next_cursor: null
  });
  const [taskPlans, setTaskPlans] = useState<OrganizationTaskPlanPage["items"]>([]);
  const [size, setSize] = useState({ width: 1000, height: 650 });
  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 });
  const mapRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const focusBeforeDialog = useRef<HTMLElement | null>(null);
  const drag = useRef<{
    id: string | null;
    pointer: number;
    sx: number;
    sy: number;
    view: typeof view;
    nextView?: typeof view;
    nodes: TeamPlanet[];
    moved: boolean;
    points: Map<string, { x: number; y: number }>;
  } | null>(null);
  const frame = useRef<number | null>(null);
  const wasDragging = useRef(false);
  const lock = useRef(false);
  const life = useRef<AbortController | null>(null);
  const activityTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fitted = useRef(false);
  const fittedWidth = useRef(0);
  const fittedHeight = useRef(0);
  const base = "/api/v1/stars/organizations/" + encodeURIComponent(organization.team_scope);
  const disabled = busy || dirty || mustRefresh;
  const planets = teamPlanets(draft, canvas);
  const planet = planets.find((p) => p.participant_id === selected);
  const participant = draft.participants.find((p) => p.id === selected);
  const managerAssignments = draft.assignments.filter(
    (a) =>
      a.status !== "retired" &&
      a.participant_id !== selected &&
      a.role !== "executor" &&
      !draft.participants.find((p) => p.id === a.participant_id)?.archived
  );
  const participantsByAssignment = new Map(
    draft.assignments.map((assignment) => [assignment.id, assignment.participant_id])
  );
  const observed = new Map<string, Edge>();
  const observe = (from: string, to: string, kind: string, label: string) => {
    if (from === to) return;
    const id = `${kind}:${from}:${to}`;
    if (!observed.has(id)) observed.set(id, { id, from, to, kind, label });
  };
  for (const message of messages.items) {
    if (message.author.kind !== "agent") continue;
    for (const recipient of message.recipients)
      observe(
        message.author.participant_id,
        recipient.participant_id,
        "observed-chat",
        "Сообщение агента"
      );
  }
  for (const plan of taskPlans) {
    if (plan.organization_version !== organization.version) continue;
    const assignments = new Map(plan.input.nodes.map((node) => [node.id, node.assignment_id]));
    for (const node of plan.input.nodes) {
      const to = participantsByAssignment.get(node.assignment_id);
      for (const dependency of node.depends_on) {
        const from = participantsByAssignment.get(assignments.get(dependency) ?? "");
        if (from && to) observe(from, to, "observed-task", plan.input.title);
      }
    }
  }
  const edges: Edge[] = [
    ...reportingEdges(draft).filter(
      (edge) => !planets.some((p) => p.participant_id === edge.to && p.satellite_of === edge.from)
    ),
    ...canvas.edges,
    ...observed.values(),
    ...planets
      .filter((p) => p.satellite_of)
      .map((p) => ({
        id: "satellite-" + p.participant_id,
        from: p.satellite_of!,
        to: p.participant_id,
        kind: "satellite",
        label: "Субагент"
      }))
  ];
  const edge = edges.find((e) => e.id === selectedEdge);
  const projectPoint = (p: { x: number; y: number }) => ({
    x: p.x * view.zoom + view.x,
    y: p.y * view.zoom + view.y
  });
  const zoomTo = (zoom: number) => {
    const x = size.width / 2;
    const y = size.height / 2;
    setView((current) => ({
      zoom,
      x: bounds(x - ((x - current.x) * zoom) / current.zoom),
      y: bounds(y - ((y - current.y) * zoom) / current.zoom)
    }));
  };
  const edgePath = (e: Edge, points?: Map<string, { x: number; y: number }>, viewport = view) => {
    const from = points?.get(e.from) ?? planets.find((p) => p.participant_id === e.from),
      to = points?.get(e.to) ?? planets.find((p) => p.participant_id === e.to);
    if (!from || !to) return "";
    const bend = e.kind === "report" ? 1 : -1;
    const a = { x: from.x * viewport.zoom + viewport.x, y: from.y * viewport.zoom + viewport.y },
      b = { x: to.x * viewport.zoom + viewport.x, y: to.y * viewport.zoom + viewport.y };
    return `M${a.x} ${a.y} Q${(a.x + b.x) / 2 + bend * 34} ${(a.y + b.y) / 2 - bend * 38} ${b.x} ${b.y}`;
  };
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const schedulePanel = useRef<HTMLDetailsElement>(null);
  const revealSchedule = useRef(false);
  useEffect(() => {
    if (section !== "tasks" || !revealSchedule.current) return;
    revealSchedule.current = false;
    const panel = schedulePanel.current;
    if (!panel) return;
    panel.open = true;
    panel.querySelector("summary")?.focus({ preventScroll: true });
    panel.scrollIntoView({ block: "start" });
  }, [section]);

  const navigate = (next: Section) => {
    pop(null);
    setNotice("");
    setMode("move");
    setLinkStart("");
    setSection(next);
    setShowChart(false);
    setMenu(false);
    setVisited((current) => (current.includes(next) ? current : [...current, next]));
  };
  const fail = (error: unknown) => {
    if (error instanceof MemberRequestError && [401, 403, 410, 423].includes(error.status))
      onAccessLost();
    else
      setMapIssue(
        error instanceof MemberRequestError && error.status === 409
          ? "Карта или состав команды изменились. Загрузите сохранённую карту; ваши изменения пока остаются в этом окне."
          : "Не удалось подтвердить операцию. Проверьте подключение и обновите состояние перед повтором."
      );
  };
  const fit = () => {
    const map = mapRef.current;
    if (!map || !planets.length) return;
    const { width, height } = map.getBoundingClientRect();
    const panel = selected && width > 650 ? 300 : 0;
    const minX = Math.min(...planets.map((p) => p.x)),
      maxX = Math.max(...planets.map((p) => p.x)),
      minY = Math.min(...planets.map((p) => p.y)),
      maxY = Math.max(...planets.map((p) => p.y));
    const zoom = Math.max(
      0.15,
      Math.min(
        1.25,
        (width - panel - 150) / Math.max(260, maxX - minX),
        (height - 195) / Math.max(260, maxY - minY)
      )
    );
    setView({
      zoom,
      x: (width - panel) / 2 - ((minX + maxX) / 2) * zoom,
      y: height / 2 - ((minY + maxY) / 2) * zoom
    });
  };
  const reloadCanvas = async () => {
    const signal = life.current?.signal;
    if (!signal || signal.aborted || lock.current) return;
    lock.current = true;
    setMapBusy(true);
    setMapIssue("");
    try {
      const next = await membershipRequest<OrganizationCanvasView>(base + "/canvas", signal);
      if (
        next.team_scope !== organization.team_scope ||
        next.organization_version !== organization.version
      )
        throw Error("CANVAS_SCOPE");
      if (!signal.aborted) {
        setCanvas(next.canvas);
        setCanvasVersion(next.version);
        setMapDirty(false);
        setMapLoaded(true);
        fitted.current = next.version > 0;
        if (next.version > 0) setView(next.canvas.viewport);
      }
    } catch (error) {
      if (!signal.aborted) fail(error);
    } finally {
      if (life.current?.signal === signal) {
        lock.current = false;
        if (!signal.aborted) setMapBusy(false);
      }
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    lock.current = false;
    void reloadCanvas();
    return () => {
      controller.abort();
      if (frame.current) cancelAnimationFrame(frame.current);
      if (activityTimer.current) clearTimeout(activityTimer.current);
    };
  }, []);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(map);
    return () => observer.disconnect();
  }, [section]);
  useEffect(() => {
    if (!mapLoaded || !planets.length || !size.width || section !== "map") return;
    const resized = fittedWidth.current > 0 && Math.abs(fittedWidth.current - size.width) > 100;
    if (
      !fitted.current ||
      resized ||
      (fittedHeight.current > 0 && Math.abs(size.height - fittedHeight.current) > 50) ||
      (!fittedWidth.current && size.width < 600)
    ) {
      fit();
      fitted.current = true;
    }
    fittedWidth.current = size.width;
    fittedHeight.current = size.height;
  }, [mapLoaded, size.width, size.height, planets.length, section]);
  useEffect(() => {
    const stop = () => {
      if (document.hidden) setActivity(null);
    };
    document.addEventListener("visibilitychange", stop);
    return () => document.removeEventListener("visibilitychange", stop);
  }, []);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (mapDirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [mapDirty]);
  const saveCanvas = async () => {
    const signal = life.current?.signal;
    if (!signal || disabled || lock.current || !mapLoaded) return;
    const active = new Set(planets.map((p) => p.participant_id));
    const next: OrganizationCanvas = {
      nodes: planets.map(({ participant_id, x, y, color, satellite_of }) => ({
        participant_id,
        x,
        y,
        color,
        satellite_of
      })),
      edges: canvas.edges.filter((e) => active.has(e.from) && active.has(e.to)),
      viewport: view
    };
    lock.current = true;
    setMapBusy(true);
    setMapIssue("");
    try {
      const saved = await membershipRequest<OrganizationCanvasView>(
        base + "/canvas",
        signal,
        "PUT",
        {
          expected_version: canvasVersion,
          expected_organization_version: organization.version,
          canvas: next
        }
      );
      if (saved.team_scope !== organization.team_scope || saved.version !== canvasVersion + 1)
        throw Error("CANVAS_SCOPE");
      if (!signal.aborted) {
        setCanvas(saved.canvas);
        setCanvasVersion(saved.version);
        setMapDirty(false);
        setNotice("");
      }
    } catch (error) {
      if (!signal.aborted) fail(error);
    } finally {
      lock.current = false;
      if (!signal.aborted) setMapBusy(false);
    }
  };
  const choose = (id: string) => {
    if (wasDragging.current) {
      wasDragging.current = false;
      return;
    }
    if (mode === "connect") {
      if (!linkStart) {
        setLinkStart(id);
        setNotice("Теперь выберите вторую планету.");
      } else if (linkStart !== id) {
        setEdgeFrom(linkStart);
        setEdgeTo(id);
        setLinkStart("");
        setMode("move");
        setNotice("");
        openForm("edge");
      }
      return;
    }
    setSelected(id);
    setSelectedEdge("");
    setInspectorTab("overview");
  };
  const snapshotNodes = (points: Map<string, { x: number; y: number }>) => {
    setCanvas((current) => ({
      ...current,
      nodes: planets.map((p) => ({
        participant_id: p.participant_id,
        x: bounds(points.get(p.participant_id)?.x ?? p.x),
        y: bounds(points.get(p.participant_id)?.y ?? p.y),
        color: p.color,
        satellite_of: p.satellite_of
      }))
    }));
    setMapDirty(true);
  };
  const [names, setNames] = useState(true),
    [paths, setPaths] = useState(true);
  const [filter, setFilter] = useState("");
  const [palette, setPalette] = useState("violet");
  const railStart = useRef(0);
  const [fold, collapse] = useState(false);
  const [tour, showTour] = useState(false);
  const [skins, setSkins] = useState<Record<string, Look>>({});
  const [look, styleAgent] = useState<Look>({ skin: "orbi", mood: "idle" });
  const [planetColor, setPlanetColor] =
    useState<OrganizationAgentAppearance["planet_color"]>("sand");
  const [popup, pop] = useState<{ x: number; y: number; id: string } | null>(null);
  const [line, trace] = useState<{ from: string; x: number; y: number } | null>(null);
  const [ready, init] = useState(false);
  const [storageIssue, warnStorage] = useState(false);
  const spawn = useRef<{ x: number; y: number } | null>(null);
  const placement = useRef<{ id: string; coords: Map<string, { x: number; y: number }> } | null>(
    null
  );
  const hold = useRef<number | undefined>(undefined);
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; x: number; y: number; zoom: number } | null>(null);
  const [reduced, reduce] = useState(false);
  const prefKey = "stars.view.17." + organization.team_scope;
  const animated = motion && !reduced;
  const costume = (id: string): Look => {
    const i = planets.findIndex((p) => p.participant_id === id);
    const choice = draft.participants.find((p) => p.id === id)?.appearance ??
      skins[id] ?? { skin: looks[Math.max(0, i) % looks.length]!, mood: "idle" };
    return planets[i]?.status === "paused" ? { ...choice, mood: "sleep" } : choice;
  };
  useEffect(() => {
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => reduce(mq.matches || document.documentElement.dataset.still === "true");
    update();
    mq.addEventListener("change", update);
    try {
      const pref = JSON.parse(localStorage.getItem(prefKey) || "{}") as {
        palette?: string;
        names?: boolean;
        paths?: boolean;
        motion?: boolean;
        fold?: boolean;
        skins?: Record<string, Look>;
      };
      setPalette(pref.palette || "violet");
      setMotion(pref.motion !== false);
      setNames(pref.names !== false);
      setPaths(pref.paths !== false);
      collapse(!!pref.fold);
      setSkins(pref.skins || {});
      showTour(!localStorage.getItem("stars.intro.18"));
    } catch {
      showTour(true);
    }
    init(true);
    return () => {
      mq.removeEventListener("change", update);
      clearTimeout(hold.current);
    };
  }, [prefKey]);
  useEffect(() => {
    if (ready)
      try {
        localStorage.setItem(
          prefKey,
          JSON.stringify({ skins, palette, motion, fold, names, paths })
        );
        warnStorage(false);
      } catch {
        warnStorage(true);
      }
  }, [ready, prefKey, skins, palette, motion, fold, names, paths]);
  useEffect(() => {
    if (!mapDirty || !mapLoaded || disabled || mapBusy || mapIssue) return;
    const timer = setTimeout(() => {
      void saveCanvas();
    }, 750);
    return () => clearTimeout(timer);
  }, [mapDirty, mapLoaded, disabled, mapBusy, mapIssue, canvas, organization.version]);
  useEffect(() => {
    const pt = placement.current;
    if (
      !pt ||
      busy ||
      dirty ||
      !mapLoaded ||
      !organization.configuration.participants.some((p) => p.id === pt.id)
    )
      return;
    placement.current = null;
    snapshotNodes(pt.coords);
  }, [busy, dirty, mapLoaded, organization.version]);
  useEffect(() => {
    if (!notice && !receipt) return;
    const timer = setTimeout(() => setNotice(""), 3200);
    return () => clearTimeout(timer);
  }, [notice, receipt]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || section !== "map") return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (drag.current) return;
      const rect = map.getBoundingClientRect(),
        x = e.clientX - rect.left,
        y = e.clientY - rect.top;
      setView((v) => {
        const zoom = Math.max(
          0.15,
          Math.min(
            3,
            v.zoom * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.04 : e.ctrlKey ? 0.01 : 0.0016))
          )
        );
        return {
          zoom,
          x: bounds(x - ((x - v.x) * zoom) / v.zoom),
          y: bounds(y - ((y - v.y) * zoom) / v.zoom)
        };
      });
    };
    map.addEventListener("wheel", wheel, { passive: false });
    return () => map.removeEventListener("wheel", wheel);
  }, [section]);
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !dialogRef.current?.open && !tour) {
        pop(null);
        setMenu(false);
        setSelected("");
        setSelectedEdge("");
        trace(null);
        setLinkStart("");
        setMode("move");
        setNotice("");
        setShowChart(false);
      }
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [tour]);
  const openAt = (x: number, y: number, id = "") => {
    pop({ x, y, id });
    setSelectedEdge("");
    setSelected("");
    setMode("move");
    setLinkStart("");
  };
  const createAt = (x: number, y: number) => {
    spawn.current = { x: bounds((x - view.x) / view.zoom), y: bounds((y - view.y) / view.zoom) };
    setSelected("");
    setSelectedEdge("");
    openForm("create");
  };
  const touchStart = (e: PointerEvent<HTMLDivElement>) => {
    pop(null);
    if (e.button !== 0 || (e.target as Element).closest(".map-empty")) return;
    const r = e.currentTarget.getBoundingClientRect(),
      x = e.clientX - r.left,
      y = e.clientY - r.top;
    const id = (e.target as Element).closest<HTMLElement>("[data-planet]")?.dataset.planet || "";
    if (e.pointerType === "touch") {
      fingers.current.set(e.pointerId, { x, y });
      clearTimeout(hold.current);
      if (fingers.current.size === 2) {
        drag.current = null;
        const [a, b] = Array.from(fingers.current.values());
        if (!a || !b) return;
        pinch.current = {
          dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
          x: ((a.x + b.x) / 2 - view.x) / view.zoom,
          y: ((a.y + b.y) / 2 - view.y) / view.zoom,
          zoom: view.zoom
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
      hold.current = window.setTimeout(() => {
        drag.current = null;
        wasDragging.current = true;
        openAt(x, y, id);
      }, 520);
    }
    if (e.shiftKey && id && !disabled && !mapBusy) {
      trace({ from: id, x, y });
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }
    if (!id && !(e.target as Element).closest(".edge-hit")) {
      setSelected("");
      setSelectedEdge("");
      setShowChart(false);
    }
    startDrag(e);
  };
  const touchMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 5) clearTimeout(hold.current);
    if (line || pinch.current || fingers.current.has(e.pointerId)) {
      const r = e.currentTarget.getBoundingClientRect(),
        x = e.clientX - r.left,
        y = e.clientY - r.top;
      if (line) {
        trace({ ...line, x, y });
        return;
      }
      fingers.current.set(e.pointerId, { x, y });
      const p = pinch.current;
      if (p) {
        const [a, b] = Array.from(fingers.current.values());
        if (!a || !b) return;
        const zoom = Math.max(
          0.15,
          Math.min(3, (p.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / p.dist)
        );
        setView({
          zoom,
          x: bounds((a.x + b.x) / 2 - p.x * zoom),
          y: bounds((a.y + b.y) / 2 - p.y * zoom)
        });
        return;
      }
    }
    moveDrag(e);
  };
  const touchEnd = (e: PointerEvent<HTMLDivElement>, cancelled = false) => {
    clearTimeout(hold.current);
    fingers.current.delete(e.pointerId);
    if (pinch.current) {
      pinch.current = null;
      fingers.current.clear();
      return;
    }
    if (line) {
      const id = document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest<HTMLElement>("[data-planet]")?.dataset.planet;
      if (!cancelled && id && id !== line.from) {
        setEdgeFrom(line.from);
        setEdgeTo(id);
        openForm("edge");
      }
      trace(null);
      return;
    }
    endDrag(e, cancelled);
  };
  // Orbit only in the presentation layer. Never write transient positions into shared storage.
  const phase = useRef(0);
  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map || section !== "map" || !planets.some((p) => p.satellite_of)) return;
    let raf = 0,
      last = performance.now();
    const pts = new Map(planets.map((p) => [p.participant_id, { x: p.x, y: p.y }]));
    const nodes = Array.from(map.querySelectorAll<HTMLElement>(".satellite[data-planet]"));
    const paths = Array.from(map.querySelectorAll<SVGPathElement>("[data-edge-path]"));
    if (!animated) {
      for (const el of nodes) {
        const p = planets.find((n) => n.participant_id === el.dataset.planet);
        if (p) {
          const a = projectPoint(p);
          el.style.transform = "translate(" + a.x + "px," + a.y + "px) translate(-50%,-50%)";
        }
      }
      for (const path of paths) {
        const e = edges.find((e) => e.id === path.dataset.edgePath);
        if (e) path.setAttribute("d", edgePath(e));
      }
      return;
    }
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = now - last;
      if (dt < 32) return;
      last = now;
      if (drag.current || line || popup || nodes.some((el) => el.matches(":hover,:focus-visible")))
        return;
      phase.current += Math.min(64, dt) * 0.00021;
      for (const el of nodes) {
        const p = planets.find((n) => n.participant_id === el.dataset.planet);
        if (!p?.satellite_of) continue;
        const parent = planets.find((n) => n.participant_id === p.satellite_of),
          center = pts.get(p.satellite_of);
        if (!parent || !center) continue;
        const dx = p.x - parent.x,
          dy = p.y - parent.y,
          t = phase.current;
        const pt = {
          x: center.x + (dx * Math.cos(t) - dy * Math.sin(t)),
          y: center.y + dy * Math.cos(t) + dx * Math.sin(t)
        };
        pts.set(p.participant_id, pt);
        const a = projectPoint(pt);
        el.style.transform = "translate(" + a.x + "px," + a.y + "px) translate(-50%,-50%)";
      }
      for (const path of paths) {
        const e = edges.find((e) => e.id === path.dataset.edgePath);
        if (e) path.setAttribute("d", edgePath(e, pts));
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [section, animated, canvas, view, draft, line, popup, taskPlans, messages]);

  const [direction, setDirection] = useState("all");
  const [showChart, setShowChart] = useState(false);
  const rotate = (direction: number) => {
    if (!planets.length || disabled || mapBusy || !mapLoaded) return;
    const center =
      planets.find((p) => p.assignments.some((a) => a.role === "chief")) ?? planets[0]!;
    const angle = (direction * Math.PI) / 12;
    snapshotNodes(
      new Map(
        planets.map((p) => {
          const x = p.x - center.x,
            y = p.y - center.y;
          return [
            p.participant_id,
            {
              x: center.x + x * Math.cos(angle) - y * Math.sin(angle),
              y: center.y + x * Math.sin(angle) + y * Math.cos(angle)
            }
          ];
        })
      )
    );
  };
  const startDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || mapBusy || !mapLoaded) return;
    wasDragging.current = false;
    if ((e.target as Element).closest(".edge-hit")) return;
    const target = (e.target as Element).closest<HTMLElement>("[data-planet]");
    if (mode === "connect" && !target) {
      setMode("move");
      setLinkStart("");
      setNotice("");
    }
    if (mode === "connect" && target) return;
    if ((e.target as Element).closest("button") && !target) return;
    drag.current = {
      id: target?.dataset.planet ?? null,
      pointer: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      view: { ...view },
      nodes: planets,
      moved: false,
      points: new Map(planets.map((p) => [p.participant_id, { x: p.x, y: p.y }]))
    };
    (target ?? e.currentTarget).setPointerCapture(e.pointerId);
  };
  const moveDrag = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.sx,
      dy = e.clientY - d.sy;
    if (Math.abs(dx) + Math.abs(dy) < 4 && !d.moved) return;
    d.moved = true;
    if (!d.id) {
      d.nextView = { ...d.view, x: bounds(d.view.x + dx), y: bounds(d.view.y + dy) };
    }
    const moving = new Set(d.id ? [d.id] : []);
    let changed = true;
    while (changed) {
      changed = false;
      for (const p of d.nodes)
        if (p.satellite_of && moving.has(p.satellite_of) && !moving.has(p.participant_id)) {
          moving.add(p.participant_id);
          changed = true;
        }
    }
    d.points = new Map(
      d.nodes.map((p) => [
        p.participant_id,
        {
          x: p.x + (moving.has(p.participant_id) ? dx / d.view.zoom : 0),
          y: p.y + (moving.has(p.participant_id) ? dy / d.view.zoom : 0)
        }
      ])
    );
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (!drag.current) return;
      const currentView = d.nextView ?? d.view;
      for (const p of d.nodes) {
        const point = d.points.get(p.participant_id)!;
        const el = mapRef.current?.querySelector<HTMLElement>(
          `[data-planet="${p.participant_id}"]`
        );
        if (el)
          el.style.transform = `translate(${point.x * currentView.zoom + currentView.x}px,${point.y * currentView.zoom + currentView.y}px) translate(-50%,-50%)`;
      }
      mapRef.current?.querySelectorAll<SVGPathElement>("[data-edge-path]").forEach((path) => {
        const edge = edges.find((edge) => edge.id === path.dataset.edgePath);
        if (edge) path.setAttribute("d", edgePath(edge, d.points, currentView));
      });
    });
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>, cancelled = false) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    if (d.moved) {
      wasDragging.current = Boolean(d.id);
      if (!cancelled && d.id) snapshotNodes(d.points);
      else if (!cancelled) {
        setView(d.nextView ?? d.view);
      } else {
        setView({ ...d.view });
        setCanvas((current) => ({ ...current }));
      }
    }
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const openForm = (next: NonNullable<typeof formMode>) => {
    focusBeforeDialog.current = document.activeElement as HTMLElement;
    pop(null);
    styleAgent(
      next === "edit"
        ? (participant?.appearance ?? skins[selected] ?? costume(selected))
        : { skin: looks[planets.length % looks.length]!, mood: "idle" }
    );
    setPlanetColor(
      next === "edit" ? (participant?.appearance?.planet_color ?? planet?.color ?? "sand") : "sand"
    );
    setFormError("");
    setLevel(next === "create" ? "A2" : (participant?.autonomy ?? "A2"));
    setFormMode(next);
    requestAnimationFrame(() => dialogRef.current?.showModal());
  };
  const closeForm = () => {
    spawn.current = null;
    dialogRef.current?.close();
    setFormMode(null);
    focusBeforeDialog.current?.focus();
  };
  const openChat = (id?: string) => {
    setRoom(id ? { kind: "agent", id } : { kind: "all" });
    navigate("chat");
  };
  const flash = (from: string, to: string) => {
    if (!motion || document.hidden) return;
    setActivity({ from, to, key: Date.now() });
    if (activityTimer.current) clearTimeout(activityTimer.current);
    activityTimer.current = setTimeout(() => setActivity(null), 1400);
  };
  const loadHistory = async () => {
    const signal = life.current?.signal;
    if (!signal) return;
    try {
      const next = await membershipRequest<OrganizationMessagePage>(base + "/messages", signal);
      if (!signal.aborted) setMessages(next);
    } catch (error) {
      if (!signal.aborted) fail(error);
    }
  };
  useEffect(() => {
    if (section === "files" || section === "log" || section === "map") void loadHistory();
    if (section !== "map") return;
    const controller = new AbortController();
    void membershipRequest<OrganizationTaskPlanPage>(base + "/task-plans", controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setTaskPlans(result.items);
      })
      .catch((error) => {
        if (!controller.signal.aborted) fail(error);
      });
    return () => controller.abort();
  }, [section, organization.version]);
  const duplicateAgent = () => {
    if (!participant || participant.kind !== "agent" || disabled) return;
    if (
      !window.confirm(
        "Создать отдельного агента с теми же настройками? Новая копия будет приостановлена. История, память, задачи и лимиты не копируются."
      )
    )
      return;
    try {
      const next = copyAgent(draft, participant.id);
      const created = next.participants[next.participants.length - 1]!;
      const source = planets.find((item) => item.participant_id === participant.id);
      const coords = new Map(
        planets.map((item) => [item.participant_id, { x: item.x, y: item.y }] as const)
      );
      if (source) coords.set(created.id, { x: bounds(source.x + 150), y: bounds(source.y + 100) });
      placement.current = { id: created.id, coords };
      // Persisted appearance is copied by copyAgent; local-only legacy looks remain local.
      if (!created.appearance)
        setSkins((current) => ({ ...current, [created.id]: costume(participant.id) }));
      onSave(next);
      setSelected(created.id);
      setSelectedEdge("");
      setInspectorTab("overview");
      setNotice("Копия подготовлена. Ожидается подтверждение сохранения.");
    } catch (error) {
      setMapIssue(error instanceof Error ? error.message : "Не удалось скопировать агента.");
    }
  };
  const submitForm = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setFormError("");
    try {
      if (formMode === "edge") {
        if (!edgeFrom || !edgeTo || edgeFrom === edgeTo)
          throw Error("Выберите две разные планеты.");
        setCanvas((c) => ({
          ...c,
          edges: [
            ...c.edges,
            {
              id: crypto.randomUUID(),
              from: edgeFrom,
              to: edgeTo,
              kind: data.get("kind") as OrganizationCanvas["edges"][number]["kind"],
              label: field(data, "label").trim()
            }
          ]
        }));
        setMapDirty(true);
        setMode("move");
        closeForm();
        return;
      }
      if (formMode === "create") {
        const next = quickAgent(draft, {
          id: crypto.randomUUID(),
          assignmentId: crypto.randomUUID(),
          departmentId: crypto.randomUUID(),
          name: field(data, "name"),
          role: field(data, "function"),
          manager: field(data, "manager"),
          instructions: field(data, "instructions"),
          autonomy: level,
          satellite: data.get("satellite") === "on"
        });
        const id = next.participants[next.participants.length - 1]!.id;
        const created = next.participants[next.participants.length - 1]!;
        created.appearance = { ...look, planet_color: planetColor };
        if (created.agent_profile && field(data, "goal").trim())
          created.agent_profile.goal = field(data, "goal").trim();
        if (created.agent_profile && field(data, "behavior").trim())
          created.agent_profile.behavior = field(data, "behavior").trim();
        if (spawn.current && data.get("satellite") !== "on")
          placement.current = {
            id,
            coords: new Map([
              ...planets.map((p) => [p.participant_id, { x: p.x, y: p.y }] as const),
              [id, spawn.current]
            ])
          };
        onSave(next);
        closeForm();
        return;
      }
      if (!participant) throw Error("Сначала выберите агента.");
      if (formMode === "delete") {
        onSave(retireAgent(draft, participant.id, field(data, "replacement")));
        closeForm();
        setSelected("");
        return;
      }
      if (formMode === "edit") {
        const name = field(data, "name").trim(),
          fn = field(data, "function").trim();
        if (!name || !fn) throw Error("Заполните имя и назначение.");
        const next = {
          ...draft,
          participants: draft.participants.map((p) =>
            p.id === participant.id
              ? {
                  ...p,
                  name,
                  autonomy: level,
                  ...(p.kind === "agent"
                    ? {
                        appearance: { ...look, planet_color: planetColor },
                        agent_profile: {
                          ...p.agent_profile,
                          function: fn,
                          goal: field(data, "goal").trim(),
                          behavior:
                            field(data, "behavior").trim() ||
                            "Выполняй свою роль и соблюдай разрешения.",
                          instructions: field(data, "instructions"),
                          lifetime: p.agent_profile?.lifetime ?? ("permanent" as const),
                          communication: p.agent_profile?.communication ?? defaultAgentCommunication
                        }
                      }
                    : {})
                }
              : p
          )
        };
        if (participant.kind === "human")
          setSkins((current) => ({ ...current, [participant.id]: look }));
        onSave(next);
        closeForm();
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Не удалось подготовить изменения.");
    }
  };
  const activeSection = sections.find(([key]) => key === section)!;
  const files = [
    ...new Map(
      messages.items.flatMap((m) => m.artifacts ?? []).map((a) => [a.artifact_id, a])
    ).values()
  ];
  return (
    <section
      className={styles.console}
      aria-label="Stars — управление командой"
      data-variant="b"
      data-stars-world={palette}
      data-space={section}
      data-fold={fold}
      data-motion={animated}
      data-tour={tour}
      data-names={names}
      data-paths={paths}
    >
      {tour && (
        <Welcome
          still={!animated}
          close={() => {
            showTour(false);
            try {
              localStorage.setItem("stars.intro.18", "1");
            } catch {
              warnStorage(true);
            }
          }}
        />
      )}
      <button className="space-mobile" aria-label="Разделы Stars" onClick={() => setMenu(!menu)}>
        <WorkspaceIcon name="panel-open" />
      </button>
      {menu && (
        <button
          className="space-dismiss"
          aria-label="Закрыть меню"
          onClick={() => setMenu(false)}
        />
      )}
      <div
        className="rail-pull"
        aria-hidden="true"
        onPointerDown={(e) => {
          railStart.current = e.clientX;
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (
            e.currentTarget.hasPointerCapture(e.pointerId) &&
            Math.abs(e.clientX - railStart.current) > 20
          )
            collapse(e.clientX < railStart.current);
        }}
      />
      <aside className={"stars-navigation " + (menu ? "open" : "")} aria-label="Разделы Stars">
        <nav>
          <a
            href="/?mode=kosmora&space=kosmora"
            className="back-home"
            aria-label="В Kosmora"
            title="В Kosmora"
            onClick={(e) => {
              if ((dirty || mapDirty) && !confirm("Выйти из Stars без сохранения изменений?")) {
                e.preventDefault();
                return;
              }
              if (
                onHome &&
                !e.ctrlKey &&
                !e.metaKey &&
                !e.shiftKey &&
                !e.altKey &&
                e.button === 0
              ) {
                e.preventDefault();
                onHome();
              }
            }}
          >
            <WorkspaceIcon name="arrow" />
            <span>В Kosmora</span>
          </a>
          <button
            className="world-brand"
            title={fold ? "Развернуть меню" : "Свернуть меню"}
            aria-label={fold ? "Развернуть меню" : "Свернуть меню"}
            onClick={() => collapse(!fold)}
          >
            <WorkspaceIcon name={fold ? "panel-open" : "panel-close"} />
            <span>Stars</span>
            <i className="brand-star">
              <WorkspaceIcon name="multi-agent" />
            </i>
          </button>
          <a
            href="/agent-studio"
            aria-label="Agent Studio"
            title="Agent Studio"
            className="agent-studio-link"
            onClick={(e) => {
              if ((dirty || mapDirty) && !confirm("Выйти из Stars без сохранения изменений?"))
                e.preventDefault();
            }}
          >
            <WorkspaceIcon name="studio" />
            <span>Agent Studio</span>
          </a>
          {sections.map(([key, title, icon]) => (
            <button
              type="button"
              title={title}
              data-destination={key}
              aria-label={title}
              aria-current={section === key ? "page" : undefined}
              key={key}
              onClick={() => navigate(key)}
            >
              <WorkspaceIcon name={icon} />
              <span className="nav-label">{key === "members" ? "Участники" : title}</span>
            </button>
          ))}
          <button
            type="button"
            title="Графики"
            aria-label="Графики"
            aria-pressed={showChart}
            onClick={() => {
              navigate("map");
              setSelected("");
              setSelectedEdge("");
              setShowChart(!showChart);
            }}
          >
            <WorkspaceIcon name="canvas" />
            <span className="nav-label">Графики</span>
          </button>
          <button
            type="button"
            title="Организации"
            aria-label="Организации"
            onClick={() => {
              if (!(mapDirty || dirty) || confirm("Перейти к списку организаций без сохранения?"))
                onDirectory();
            }}
          >
            <WorkspaceIcon name="projects" />
            <span className="nav-label">Организации</span>
          </button>
        </nav>
      </aside>
      <div className="stars-main">
        {section !== "map" && (
          <div className="workspace-sky">
            <Stardust x={0} y={0} />
          </div>
        )}
        {section !== "map" && (
          <header className="main-header">
            <div className="heading">
              <button
                className="icon-button mobile-menu"
                onClick={() => setMenu((v) => !v)}
                aria-label="Открыть разделы"
              >
                <WorkspaceIcon name="panel-open" />
              </button>
              <div>
                <div className="breadcrumb">
                  <button onClick={onDirectory}>Stars</button>
                  <span>/</span>
                  {organization.configuration.name}
                </div>
                <h1>{activeSection[1]}</h1>
              </div>
            </div>
            <button
              className="return-sky"
              onClick={() => navigate("map")}
              aria-label="Вернуться на карту"
            >
              <WorkspaceIcon name="close" />
            </button>
          </header>
        )}
        {storageIssue && (
          <p role="alert" className="console-notice">
            Не удалось сохранить оформление на устройстве.
          </p>
        )}
        {(issue || mapIssue) && (
          <p role="alert" className="console-notice error">
            <span>{issue || mapIssue}</span>
            {mapIssue && (
              <button
                onClick={() => {
                  if (!mapDirty || confirm("Заменить локальную карту сохранённой?"))
                    void reloadCanvas();
                }}
              >
                Загрузить карту
              </button>
            )}
            <button onClick={onReload}>Обновить команду</button>
          </p>
        )}
        {(notice || (receipt && section !== "map")) && (
          <p role="status" className="console-notice">
            {notice || receipt}
          </p>
        )}
        <div className="stars-workspace">
          {section === "map" && showChart && (
            <aside className="orbit-chart">
              <button
                type="button"
                aria-label="Закрыть графики"
                onClick={() => setShowChart(false)}
              >
                ×
              </button>
              <h2>Связи команды</h2>
              <select
                value={direction}
                aria-label="Направление связей"
                onChange={(e) => setDirection(e.target.value)}
              >
                <option value="all">Все связи</option>
                <option value="in">Входящие</option>
                <option value="out">Исходящие</option>
              </select>
              <p>
                {planets.length} агентов · {edges.length} связей
              </p>
              {planets.map((p) => {
                const n = edges.filter(
                  (e) =>
                    (direction !== "in" && e.from === p.participant_id) ||
                    (direction !== "out" && e.to === p.participant_id)
                ).length;
                return (
                  <div key={p.participant_id}>
                    <span className="meter-label">
                      <Face look={costume(p.participant_id)} />
                      {p.name}
                      <b>{n}</b>
                    </span>
                    <meter
                      min={0}
                      max={Math.max(1, edges.length)}
                      value={n}
                      aria-label={"Связи · " + p.name}
                    />
                  </div>
                );
              })}
            </aside>
          )}
          <div className="map-layout" hidden={section !== "map"}>
            <section className="map-region" aria-label="Карта агентов">
              <div
                className="map"
                ref={mapRef}
                tabIndex={0}
                role="region"
                aria-label="Карта команды. Enter — добавить агента, 0 — показать всех"
                onPointerDown={touchStart}
                onPointerMove={touchMove}
                onPointerUp={(e) => touchEnd(e)}
                onPointerCancel={(e) => touchEnd(e, true)}
                onDoubleClick={(e) => {
                  if (!disabled && !(e.target as Element).closest("button,.edge-hit")) {
                    const r = e.currentTarget.getBoundingClientRect();
                    createAt(e.clientX - r.left, e.clientY - r.top);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  clearTimeout(hold.current);
                  const r = e.currentTarget.getBoundingClientRect();
                  openAt(
                    e.clientX - r.left,
                    e.clientY - r.top,
                    (e.target as Element).closest<HTMLElement>("[data-planet]")?.dataset.planet ||
                      ""
                  );
                }}
                onKeyDown={(e) => {
                  if (e.key === "0") fit();
                  if (e.key === "+" || e.key === "=") zoomTo(Math.min(3, view.zoom * 1.18));
                  if (e.key === "-") zoomTo(Math.max(0.15, view.zoom / 1.18));
                  if (e.key === "Enter" && e.target === e.currentTarget && !disabled)
                    createAt(size.width / 2, size.height / 2);
                }}
              >
                <Stardust x={view.x} y={view.y} />
                <svg
                  className="team-lines"
                  aria-label="Связи между агентами"
                  width={size.width}
                  height={size.height}
                >
                  {line && (
                    <path
                      className="trail"
                      d={
                        "M" +
                        projectPoint(planets.find((p) => p.participant_id === line.from)!).x +
                        " " +
                        projectPoint(planets.find((p) => p.participant_id === line.from)!).y +
                        " L" +
                        line.x +
                        " " +
                        line.y
                      }
                    />
                  )}
                  {edges.map((e) => {
                    const d = edgePath(e);
                    return d ? (
                      <g
                        key={e.id}
                        data-dim={!!selected && e.from !== selected && e.to !== selected}
                      >
                        <path data-edge-path={e.id} d={d} className="flow-dot" />
                        <path
                          data-edge-path={e.id}
                          className={
                            "connection " + e.kind + (selectedEdge === e.id ? " selected" : "")
                          }
                          d={d}
                        />
                        <path
                          data-edge-path={e.id}
                          className="edge-hit"
                          d={d}
                          role="button"
                          tabIndex={0}
                          aria-label={
                            (e.label || edgeNames[e.kind]) +
                            ": " +
                            planets.find((p) => p.participant_id === e.from)?.name +
                            " — " +
                            planets.find((p) => p.participant_id === e.to)?.name
                          }
                          onClick={() => {
                            setSelected("");
                            setSelectedEdge(e.id);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" || event.key === " ") {
                              event.preventDefault();
                              setSelected("");
                              setSelectedEdge(e.id);
                            }
                          }}
                        />
                      </g>
                    ) : null;
                  })}
                  {animated && activity && (
                    <circle key={activity.key} r="4" className="signal-particle">
                      <animateMotion
                        path={edgePath({ id: "signal", ...activity, kind: "chat", label: "" })}
                        dur="1.2s"
                        repeatCount="1"
                      />
                    </circle>
                  )}
                </svg>
                {planets.map((p) => {
                  const point = projectPoint(p);
                  return (
                    <button
                      key={p.participant_id}
                      data-planet={p.participant_id}
                      className={
                        "planet-node " +
                        p.color +
                        (p.satellite_of ? " satellite" : "") +
                        (p.assignments.some((a) => a.role === "chief") ? " chief" : "") +
                        (p.status === "paused" ? " paused" : "")
                      }
                      style={{
                        transform: `translate(${point.x}px,${point.y}px) translate(-50%,-50%)`
                      }}
                      aria-label={p.name + ", " + p.function + (p.satellite_of ? ", субагент" : "")}
                      aria-pressed={selected === p.participant_id || linkStart === p.participant_id}
                      title={p.name + " · " + p.function}
                      onClick={() => choose(p.participant_id)}
                      onKeyDown={(e) => {
                        const changes: Record<string, [number, number]> = {
                          ArrowLeft: [-1, 0],
                          ArrowRight: [1, 0],
                          ArrowUp: [0, -1],
                          ArrowDown: [0, 1]
                        };
                        if (changes[e.key] && mapLoaded) {
                          e.preventDefault();
                          const delta = changes[e.key]!;
                          snapshotNodes(
                            new Map([
                              [
                                p.participant_id,
                                {
                                  x: p.x + delta[0] * (e.shiftKey ? 50 : 10),
                                  y: p.y + delta[1] * (e.shiftKey ? 50 : 10)
                                }
                              ]
                            ])
                          );
                        }
                      }}
                    >
                      <Face look={costume(p.participant_id)} />
                      <strong>{p.name}</strong>
                      <small>
                        {p.satellite_of ? "Спутник · " : ""}
                        {p.function}
                      </small>
                    </button>
                  );
                })}
                {!planets.length && (
                  <div className="empty map-empty">
                    <Face look={{ skin: "violet", mood: "happy" }} />
                    <h2>Соберите свою команду</h2>
                    <p>
                      Создайте первого агента. Он появится на карте, а субагенты будут его
                      спутниками.
                    </p>
                    <button
                      className="button primary"
                      onClick={() => {
                        setSelected("");
                        openForm("create");
                      }}
                      disabled={disabled}
                    >
                      Добавить агента
                    </button>
                  </div>
                )}
              </div>
              {popup && (
                <div
                  className="sky-context"
                  style={{
                    left: Math.max(6, Math.min(popup.x, size.width - 234)),
                    top: Math.max(6, Math.min(popup.y, size.height - 308))
                  }}
                >
                  {popup.id ? (
                    <>
                      <button
                        onClick={() => {
                          choose(popup.id);
                          pop(null);
                        }}
                      >
                        Открыть профиль
                      </button>
                      <button
                        onClick={() => {
                          pop(null);
                          openChat(popup.id);
                        }}
                      >
                        Написать агенту
                      </button>
                      <button
                        disabled={disabled}
                        onClick={() => {
                          setMode("connect");
                          setLinkStart(popup.id);
                          setNotice("Выберите второго агента");
                          pop(null);
                        }}
                      >
                        Связать с агентом
                      </button>
                      <button
                        disabled={disabled}
                        onClick={() => {
                          setSelected(popup.id);
                          openForm("create");
                        }}
                      >
                        Создать субагента
                      </button>
                    </>
                  ) : (
                    <>
                      <button disabled={disabled} onClick={() => createAt(popup.x, popup.y)}>
                        Создать агента
                      </button>
                      <button
                        onClick={() => {
                          fit();
                          pop(null);
                        }}
                      >
                        Показать всю команду
                      </button>
                      <button
                        onClick={() => {
                          rotate(-1);
                          pop(null);
                        }}
                      >
                        Повернуть влево
                      </button>
                      <button
                        onClick={() => {
                          rotate(1);
                          pop(null);
                        }}
                      >
                        Повернуть вправо
                      </button>
                      <button onClick={() => navigate("settings")}>Оформление карты</button>
                      <button
                        onClick={() => {
                          showTour(true);
                          pop(null);
                        }}
                      >
                        Как пользоваться Stars
                      </button>
                    </>
                  )}
                  {mapDirty && (
                    <button
                      disabled={disabled || mapBusy}
                      onClick={() => {
                        void saveCanvas();
                        pop(null);
                      }}
                    >
                      Сохранить карту
                    </button>
                  )}
                </div>
              )}
            </section>
            {(planet || edge) && (
              <aside
                className="stars-inspector"
                data-tab={planet ? inspectorTab : "edge"}
                aria-label="Выбранный агент или связь"
              >
                <div className="inspector-top">
                  {planet ? "Профиль" : "Связь агентов"}
                  <button
                    className="icon-button"
                    aria-label="Закрыть карточку"
                    onClick={() => {
                      setSelected("");
                      setSelectedEdge("");
                    }}
                  >
                    <WorkspaceIcon name="close" />
                  </button>
                </div>
                {planet ? (
                  <>
                    <div className="profile">
                      <Face look={costume(planet.participant_id)} />
                      <h2>{planet.name}</h2>
                      <p className="role">{planet.function}</p>
                      <span className={"status " + (planet.status === "paused" ? "paused" : "")}>
                        {planet.status === "paused" ? "На паузе" : "В команде"}
                      </span>
                      <p className="profile-description">
                        {participant?.agent_profile?.behavior ?? "Участник команды"}
                      </p>
                    </div>
                    <div className="inspector-tabs" aria-label="Карточка агента">
                      {[
                        ["overview", "Обзор"],
                        ["chat", "Чат"],
                        ["tasks", "Задачи"],
                        ["prefs", "Параметры"],
                        ["memory", "Память"]
                      ].map(([key, title]) => (
                        <button
                          key={key}
                          aria-pressed={inspectorTab === key}
                          onClick={() => setInspectorTab(key as typeof inspectorTab)}
                        >
                          {title}
                        </button>
                      ))}
                    </div>
                    <div className="inspector-content" data-inspect={inspectorTab}>
                      {inspectorTab === "overview" ? (
                        <>
                          <div className="detail-row">
                            <div className="field-label">Роль в команде</div>
                            {planet.assignments.map((a) => (
                              <p key={a.id}>
                                {a.title} ·{" "}
                                {a.role === "chief"
                                  ? "Главный менеджер"
                                  : a.role === "manager"
                                    ? "Руководитель"
                                    : "Исполнитель"}
                              </p>
                            ))}
                          </div>
                          {participant?.agent_profile?.goal && (
                            <div className="detail-row">
                              <div className="field-label">Индивидуальная цель</div>
                              <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                                {participant.agent_profile.goal}
                              </p>
                            </div>
                          )}
                          <div className="detail-row">
                            <div className="field-label">Разрешения</div>
                            <strong>{planet.autonomy}</strong> ·{" "}
                            {permissionLabels[levelNumber(planet.autonomy)]}
                            <p className="bottom-note">
                              Доступно с учётом ограничений —{" "}
                              {organization.assignments
                                .filter((a) =>
                                  planet.assignments.some((p) => p.id === a.assignment_id)
                                )
                                .map((a) => a.effective_autonomy_ceiling)
                                .join(", ") || "Нет активного назначения"}
                            </p>
                          </div>
                          <button
                            className="button subtle"
                            onClick={() => {
                              setSelected("");
                              setNotice("Выберите второго агента");
                              setEdgeFrom(planet.participant_id);
                              setMode("connect");
                              setLinkStart(planet.participant_id);
                            }}
                          >
                            Связать с агентом
                          </button>
                        </>
                      ) : inspectorTab === "prefs" ? (
                        <>
                          <AgentControls
                            key={selected + organization.version}
                            id={selected}
                            draft={draft}
                            save={onSave}
                            disabled={disabled}
                          />
                          {participant?.kind === "agent" && (
                            <details className="advanced">
                              <summary>Расписание агента</summary>
                              <OrganizationInitiatives
                                key={selected + ":" + organization.version}
                                organization={organization}
                                participantId={selected}
                                disabled={disabled}
                                onAccessLost={onAccessLost}
                              />
                            </details>
                          )}
                          <AgentHistory
                            key={selected + ":" + organization.version}
                            organization={organization}
                            participantId={selected}
                            onAccessLost={onAccessLost}
                          />
                        </>
                      ) : inspectorTab === "memory" ? (
                        <OrganizationMemory
                          key={selected + organization.version}
                          agent={selected}
                          organization={organization}
                          disabled={disabled}
                          onAccessLost={onAccessLost}
                        />
                      ) : inspectorTab === "chat" ? (
                        <>
                          <TeamChat
                            key={planet.participant_id + ":" + organization.version}
                            organization={organization}
                            room={{ kind: "agent", id: planet.participant_id }}
                            setRoom={setRoom}
                            onActivity={flash}
                            onAccessLost={onAccessLost}
                            disabled={disabled}
                            avatar={(id) => <Face look={costume(id)} />}
                            compact
                          />
                          <button
                            className="button"
                            onClick={() => openChat(planet.participant_id)}
                          >
                            Все диалоги
                          </button>
                        </>
                      ) : (
                        <>
                          {taskPlans
                            .filter((plan) => plan.organization_version === organization.version)
                            .flatMap((plan) =>
                              plan.input.nodes
                                .filter((n) =>
                                  planet.assignments.some((a) => a.id === n.assignment_id)
                                )
                                .map((n) => (
                                  <div className="detail-row" key={plan.input.title + n.id}>
                                    <small>{plan.input.title}</small>
                                    <strong>{n.title}</strong>
                                  </div>
                                ))
                            )}
                          {!taskPlans.some(
                            (plan) =>
                              plan.organization_version === organization.version &&
                              plan.input.nodes.some((n) =>
                                planet.assignments.some((a) => a.id === n.assignment_id)
                              )
                          ) && (
                            <p className="description">
                              В загруженных планах нет поручений для этого агента.
                            </p>
                          )}
                          <button className="button primary" onClick={() => navigate("tasks")}>
                            Открыть задачи
                          </button>
                        </>
                      )}
                      <div className="inspector-actions" hidden={inspectorTab !== "overview"}>
                        <button
                          className="button subtle"
                          onClick={() => openForm("edit")}
                          disabled={disabled}
                        >
                          <WorkspaceIcon name="settings" />
                          Настроить
                        </button>
                        {participant?.kind === "agent" && (
                          <button
                            className="button subtle"
                            onClick={duplicateAgent}
                            disabled={disabled}
                          >
                            Копировать агента
                          </button>
                        )}
                        <button
                          className="button subtle"
                          disabled={disabled}
                          onClick={() =>
                            onSave({
                              ...draft,
                              participants: draft.participants.map((p) =>
                                p.id === planet.participant_id
                                  ? { ...p, status: p.status === "paused" ? "active" : "paused" }
                                  : p
                              )
                            })
                          }
                        >
                          {planet.status === "paused" ? "Продолжить" : "Пауза"}
                        </button>
                        <button
                          className="button"
                          onClick={() => openForm("create")}
                          disabled={disabled}
                        >
                          Создать субагента
                        </button>
                        <button
                          className="button danger"
                          onClick={() => openForm("delete")}
                          disabled={disabled}
                        >
                          <WorkspaceIcon name="trash" />
                          Удалить агента
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  edge && (
                    <div className="inspector-content" data-inspect={inspectorTab}>
                      <h2>{edge.label || edgeNames[edge.kind]}</h2>
                      <p className="connection-summary">
                        {planets.find((p) => p.participant_id === edge.from)?.name} →{" "}
                        {planets.find((p) => p.participant_id === edge.to)?.name}
                      </p>
                      <p className="description">
                        {edge.kind === "report"
                          ? "Руководитель распределяет задачи и принимает результат. Структура меняется через настройки команды."
                          : edge.kind === "satellite"
                            ? "Субагент показан спутником. При перетаскивании основной планеты его спутники двигаются вместе с ней."
                            : edge.kind === "observed-chat"
                              ? "Связь появилась после записи сообщения агента."
                              : edge.kind === "observed-task"
                                ? "Связь построена по зависимости в сохранённом плане задач."
                                : "Ручная пометка на карте. Зависимости исполнения настраиваются в задачах."}
                      </p>
                      <button
                        className="button"
                        onClick={() => {
                          if (edge.kind === "observed-task" || edge.kind === "dependency") {
                            navigate("tasks");
                          } else {
                            setRoom({ kind: "pair", from: edge.from, to: edge.to });
                            navigate("chat");
                          }
                        }}
                      >
                        {edge.kind === "observed-task" || edge.kind === "dependency"
                          ? "Открыть задачи"
                          : "Открыть чат пары"}
                      </button>
                      {canvas.edges.some((e) => e.id === edge.id) && (
                        <button
                          className="button danger"
                          onClick={() => {
                            setCanvas((c) => ({
                              ...c,
                              edges: c.edges.filter((e) => e.id !== edge.id)
                            }));
                            setSelectedEdge("");
                            setMapDirty(true);
                          }}
                        >
                          Удалить связь
                        </button>
                      )}
                    </div>
                  )
                )}
              </aside>
            )}
          </div>
          {visited
            .filter((key) => key !== "map")
            .map((key) => (
              <section
                key={key}
                className={"section-body " + (key === "chat" ? "chat-section" : "")}
                hidden={section !== key}
                aria-label={sections.find(([id]) => id === key)![1]}
              >
                {key === "chat" ? (
                  <TeamChat
                    key={organization.team_scope + ":" + organization.version}
                    organization={organization}
                    room={room}
                    setRoom={setRoom}
                    disabled={disabled}
                    onAccessLost={onAccessLost}
                    avatar={(id) => <Face look={costume(id)} />}
                    onActivity={flash}
                    advanced={panels.chat}
                    onSchedule={() => {
                      revealSchedule.current = true;
                      navigate("tasks");
                    }}
                    inspect={(id, tab) => {
                      setSelected(id);
                      setSelectedEdge("");
                      setInspectorTab(tab);
                      navigate("map");
                    }}
                  />
                ) : key === "agents" ? (
                  <>
                    <div className="content-heading">
                      <div>
                        <label className="crew-search">
                          <WorkspaceIcon name="search" />
                          <input
                            type="search"
                            aria-label="Найти агента"
                            placeholder="Имя или роль"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                          />
                        </label>
                      </div>
                      <button
                        className="button"
                        onClick={() => {
                          setSelected("");
                          openForm("create");
                        }}
                        disabled={disabled}
                      >
                        Добавить агента
                      </button>
                    </div>
                    <div className="crew-list">
                      {planets
                        .filter((p) =>
                          (p.name + " " + p.function)
                            .toLowerCase()
                            .includes(filter.toLowerCase().trim())
                        )
                        .map((p) => (
                          <button
                            key={p.participant_id}
                            className="agent-row"
                            onClick={() => {
                              setSelected(p.participant_id);
                              setInspectorTab("overview");
                              setSelectedEdge("");
                              navigate("map");
                            }}
                          >
                            <Face look={costume(p.participant_id)} />
                            <span className="agent-row-info">
                              <strong>{p.name}</strong>
                              <small>
                                {p.status === "paused" ? "На паузе · " : ""}
                                {p.function}
                              </small>
                            </span>
                            <span>{p.autonomy}</span>
                            <WorkspaceIcon name="arrow" />
                          </button>
                        ))}
                    </div>
                    <p className="no-match">
                      {filter
                        ? "Никого не нашли. Попробуйте другое имя."
                        : "Добавьте первого агента на карту."}
                    </p>
                    <details className="advanced">
                      <summary>Расширенная структура и назначения</summary>
                      {panels.advanced}
                    </details>
                  </>
                ) : key === "files" ? (
                  <>
                    <div className="content-heading">
                      <div>
                        <h2>Результаты команды</h2>
                        <p>
                          Опубликованные файлы, переданные в сообщениях. Доступ проверяется при
                          скачивании.
                        </p>
                      </div>
                      <button className="button" onClick={() => void loadHistory()}>
                        Обновить
                      </button>
                    </div>
                    {files.length ? (
                      files.map((file) => (
                        <div key={file.artifact_id} className="file-row">
                          <WorkspaceIcon name="files" />
                          <div>
                            {file.name}
                            <small>
                              Версия {file.version} · {file.bytes.toLocaleString("ru")} байт
                            </small>
                          </div>
                          <a
                            className="button"
                            href={
                              "/api/v1/projects/" +
                              encodeURIComponent(file.project_id) +
                              "/work-artifacts/" +
                              encodeURIComponent(file.artifact_id) +
                              "/download"
                            }
                          >
                            Скачать
                          </a>
                        </div>
                      ))
                    ) : (
                      <div className="empty">
                        <Face look={{ skin: "orbi", mood: "think" }} />
                        <h3>Опубликованных файлов пока нет</h3>
                        <p>Результаты выполнения также доступны в задачах и чатах агентов.</p>
                        <button className="button" onClick={() => navigate("tasks")}>
                          Открыть задачи
                        </button>
                      </div>
                    )}
                    {messages.next_cursor && (
                      <p className="description">
                        Показаны файлы последней страницы сообщений. Полную историю можно загрузить
                        в чате.
                      </p>
                    )}
                  </>
                ) : key === "log" ? (
                  <>
                    <div className="content-heading">
                      <div>
                        <h2>Журнал команды</h2>
                        <p>
                          Подтверждённые сервером сообщения и авторы. История задач и совещаний
                          доступна в соответствующих разделах.
                        </p>
                      </div>
                      <button className="button" onClick={() => void loadHistory()}>
                        Обновить
                      </button>
                    </div>
                    <details className="advanced">
                      <summary>История конфигураций агентов</summary>
                      <label>
                        Агент
                        <select
                          value={historyAgent}
                          onChange={(e) => setHistoryAgent(e.target.value)}
                        >
                          <option value="">Выберите агента</option>
                          {organization.configuration.participants
                            .filter((p) => p.kind === "agent")
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                                {p.archived
                                  ? " · Архив"
                                  : p.status === "retired"
                                    ? " · Удалён"
                                    : ""}
                              </option>
                            ))}
                        </select>
                      </label>
                      {historyAgent && (
                        <AgentHistory
                          key={historyAgent + ":" + organization.version}
                          organization={organization}
                          participantId={historyAgent}
                          onAccessLost={onAccessLost}
                        />
                      )}
                    </details>
                    {messages.items.map((m) => (
                      <article className="event" key={m.sequence}>
                        <WorkspaceIcon name="chats" />
                        <div>
                          <p>
                            {m.author.kind === "agent"
                              ? (draft.participants.find(
                                  (p) =>
                                    m.author.kind === "agent" && p.id === m.author.participant_id
                                )?.name ?? "Агент")
                              : "Владелец"}
                            : {m.text}
                          </p>
                          <small>
                            {new Intl.DateTimeFormat("ru", {
                              dateStyle: "medium",
                              timeStyle: "short"
                            }).format(new Date(m.created_at))}{" "}
                            · Записано #{m.sequence}
                          </small>
                        </div>
                      </article>
                    ))}
                    {!messages.items.length && (
                      <p className="description">Новые сообщения команды появятся здесь.</p>
                    )}
                  </>
                ) : (
                  <>
                    {key === "settings" && (
                      <>
                        <Preferences
                          dirty={dirty}
                          palette={palette}
                          select={setPalette}
                          options={{ motion, names, paths }}
                          update={(id, value) =>
                            ({ motion: setMotion, names: setNames, paths: setPaths })[id](value)
                          }
                          actors={["violet", "orbi"].map((skin, i) =>
                            planets[i] ? costume(planets[i].participant_id) : { skin, mood: "idle" }
                          )}
                          again={() => {
                            navigate("map");
                            showTour(true);
                          }}
                        >
                          <h2>Правила команды</h2>
                          <Permission
                            value={draft.autonomy}
                            onChange={(autonomy) => onChange({ ...draft, autonomy })}
                            label="Уровень разрешений команды"
                          />
                          <div className="setting-actions">
                            <button
                              className="button primary"
                              disabled={!dirty || busy || mustRefresh}
                              onClick={() => onSave(draft)}
                            >
                              Сохранить структуру
                            </button>
                            <button className="button" onClick={onReload} disabled={busy}>
                              Загрузить сохранённую версию
                            </button>
                          </div>
                          <p className="description">
                            Версия {organization.version}.{" "}
                            {dirty
                              ? "Есть несохранённые изменения."
                              : "Изменения структуры сохранены."}{" "}
                            Уровни не заменяют отдельные разрешения на устройства и сервисы.
                          </p>
                          {panels.settings}
                        </Preferences>
                      </>
                    )}
                    {key === "members" && (
                      <a href="/stars/organizations/members" className="button">
                        Мои приглашения и должности
                      </a>
                    )}
                    {key !== "settings" &&
                      (key !== "memory" || section === "memory") &&
                      panels[key]}
                    {key === "tasks" && (
                      <details
                        className="advanced"
                        ref={schedulePanel}
                        onToggle={(e) => setScheduleOpen(e.currentTarget.open)}
                      >
                        <summary>Расписание и инициативы</summary>
                        {panels.schedule?.(section === "tasks" && scheduleOpen)}
                      </details>
                    )}
                  </>
                )}
              </section>
            ))}
        </div>
      </div>
      {children}
      <dialog
        ref={dialogRef}
        onCancel={() => {
          spawn.current = null;
          setFormMode(null);
        }}
        onClose={() => focusBeforeDialog.current?.focus()}
        aria-labelledby="stars-agent-dialog-title"
      >
        {formMode && (
          <form data-editor={formMode} key={formMode + ":" + selected} onSubmit={submitForm}>
            <div className="dialog-header">
              <h2 id="stars-agent-dialog-title">
                {formMode === "create"
                  ? "Новый агент"
                  : formMode === "edit"
                    ? "Настроить агента"
                    : formMode === "delete"
                      ? "Удалить агента?"
                      : "Новая связь"}
              </h2>
              <button
                className="icon-button"
                type="button"
                aria-label="Закрыть окно"
                onClick={closeForm}
              >
                <WorkspaceIcon name="close" />
              </button>
            </div>
            <div className="dialog-body">
              {formMode === "create" || formMode === "edit" ? (
                <>
                  <Wardrobe look={look} onChange={styleAgent} />
                  {(formMode === "create" || participant?.kind === "agent") && (
                    <label className="form-label">
                      Цвет планеты
                      <select
                        className="form-input"
                        value={planetColor}
                        onChange={(e) =>
                          setPlanetColor(
                            e.target.value as OrganizationAgentAppearance["planet_color"]
                          )
                        }
                      >
                        <option value="sand">Песочный</option>
                        <option value="ice">Ледяной</option>
                        <option value="blue">Синий</option>
                        <option value="slate">Графитовый</option>
                      </select>
                    </label>
                  )}
                  <label className="form-label">
                    Имя
                    <input
                      name="name"
                      className="form-input"
                      required
                      maxLength={120}
                      defaultValue={formMode === "edit" ? participant?.name : ""}
                    />
                  </label>
                  <label className="form-label">
                    За что отвечает
                    <input
                      name="function"
                      className="form-input"
                      required
                      maxLength={120}
                      defaultValue={
                        formMode === "edit"
                          ? (participant?.agent_profile?.function ?? planet?.function)
                          : ""
                      }
                    />
                  </label>
                  {(formMode === "create" || participant?.kind === "agent") && (
                    <label className="form-label">
                      Индивидуальная цель
                      <textarea
                        name="goal"
                        className="form-input"
                        maxLength={1000}
                        rows={2}
                        placeholder="Какой результат должен получить агент?"
                        defaultValue={
                          formMode === "edit" ? (participant?.agent_profile?.goal ?? "") : ""
                        }
                      />
                    </label>
                  )}
                  {formMode === "create" ? (
                    <>
                      <label className="form-label">
                        Руководитель
                        <select
                          name="manager"
                          className="form-input"
                          defaultValue={
                            planet?.assignments[0]?.id ?? managerAssignments[0]?.id ?? ""
                          }
                        >
                          <option value="">Напрямую владельцу</option>
                          {draft.assignments
                            .filter(
                              (a) =>
                                a.status !== "retired" &&
                                !draft.participants.find((p) => p.id === a.participant_id)?.archived
                            )
                            .map((a) => (
                              <option key={a.id} value={a.id}>
                                {draft.participants.find((p) => p.id === a.participant_id)?.name} ·{" "}
                                {a.title}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label className="description">
                        <input
                          type="checkbox"
                          name="satellite"
                          defaultChecked={Boolean(selected)}
                        />
                        Субагент — показать спутником руководителя
                      </label>
                    </>
                  ) : (
                    <>
                      <label className="form-label">
                        Манера работы
                        <textarea
                          name="behavior"
                          className="form-input"
                          maxLength={2000}
                          defaultValue={participant?.agent_profile?.behavior}
                        />
                      </label>
                    </>
                  )}
                  <label className="form-label">
                    Инструкции
                    <textarea
                      name="instructions"
                      className="form-input"
                      maxLength={8000}
                      defaultValue={
                        formMode === "edit" ? participant?.agent_profile?.instructions : ""
                      }
                    />
                  </label>
                  <Permission value={level} onChange={setLevel} />
                </>
              ) : formMode === "delete" ? (
                <>
                  <p>
                    Агент <strong>{participant?.name}</strong> исчезнет с активной карты. Его
                    история, память и прошлые назначения сохранятся.
                  </p>
                  <label className="form-label">
                    Передать подчинённых
                    <select name="replacement" className="form-input">
                      <option value="">Без замены, если нет подчинённых</option>
                      {planets
                        .filter((p) => p.participant_id !== selected)
                        .map((p) => (
                          <option key={p.participant_id} value={p.participant_id}>
                            {p.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <p>
                    Если остались поручения в ручных планах, вы сможете выбрать исполнителя перед
                    удалением. Действующий запуск автоматически не останавливается.
                  </p>
                </>
              ) : (
                <>
                  <label className="form-label">
                    {planets.find((p) => p.participant_id === edgeFrom)?.name} →{" "}
                    {planets.find((p) => p.participant_id === edgeTo)?.name} · Тип связи
                    <select className="form-input" name="kind">
                      <option value="collaboration">Сотрудничество</option>
                      <option value="chat">Чат</option>
                      <option value="dependency">Связь задач</option>
                    </select>
                  </label>
                  <label className="form-label">
                    Подпись
                    <input
                      name="label"
                      className="form-input"
                      maxLength={120}
                      placeholder="Например, передаёт материалы"
                    />
                  </label>
                  <p>
                    Это пометка на карте. Подчинение, зависимости исполнения и доступ меняются
                    отдельными действиями.
                  </p>
                </>
              )}
              {formError && (
                <p role="alert" className="error">
                  {formError}
                </p>
              )}
            </div>
            <div className="dialog-footer">
              <button className="button" type="button" onClick={closeForm}>
                Отмена
              </button>
              <button
                className={"button " + (formMode === "delete" ? "danger-fill" : "primary")}
                disabled={disabled}
              >
                {formMode === "delete"
                  ? "Удалить агента"
                  : formMode === "create"
                    ? "Создать агента"
                    : "Сохранить"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </section>
  );
}
