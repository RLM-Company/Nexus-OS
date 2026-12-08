"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { VisualView } from "./visual-response-schema";
import {
  fitMap,
  MAP_HEIGHT,
  MAP_WIDTH,
  panMap,
  readBoundedRoute,
  routeUrl,
  screenPoint,
  visibleTiles,
  type MapCenter,
  type RoadRoute
} from "./visual-map-core";
import styles from "./visual-response.module.css";

type View = Extract<VisualView, { type: "map" }>;
const fmt = (n: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(n);
const defaultTiles = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

function tileConfig() {
  const template = process.env.NEXT_PUBLIC_KOSMORA_MAP_TILE_TEMPLATE || defaultTiles;
  const attribution = process.env.NEXT_PUBLIC_KOSMORA_MAP_ATTRIBUTION || "";
  if (template === defaultTiles) return { template, attribution: "© OpenStreetMap contributors" };
  try {
    if (
      !template.includes("{z}") ||
      !template.includes("{x}") ||
      !template.includes("{y}") ||
      !attribution.trim()
    )
      return null;
    const url = new URL(
      template.replaceAll("{z}", "1").replaceAll("{x}", "1").replaceAll("{y}", "1")
    );
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    return { template, attribution };
  } catch {
    return null;
  }
}

export function LiveVisualMap({ view }: { view: View }) {
  const [active, setActive] = useState(false);
  const [center, setCenter] = useState<MapCenter>(() => fitMap(view.points));
  const [selected, setSelected] = useState(0);
  const [tileError, setTileError] = useState(false);
  const [route, setRoute] = useState<RoadRoute | null>(null);
  const [routeStatus, setRouteStatus] = useState("");
  const [routing, setRouting] = useState(false);
  const drag = useRef<{ x: number; y: number; id: number } | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const config = tileConfig();
  const router = routeUrl(process.env.NEXT_PUBLIC_KOSMORA_ROUTER_ORIGIN || "", view.points);
  const point = view.points[selected]!;
  const tileOrigin = config
    ? new URL(config.template.replaceAll("{z}", "1").replaceAll("{x}", "1").replaceAll("{y}", "1"))
        .origin
    : "";
  const move = (dx: number, dy: number) => setCenter((old) => panMap(old, dx, dy));
  const zoomBy = (amount: number) =>
    setCenter((old) => ({ ...old, zoom: Math.min(18, Math.max(1, old.zoom + amount)) }));
  const showAll = () =>
    setCenter(
      fitMap(
        route
          ? [
              ...view.points,
              ...route.points.filter(
                (_, i) => i % Math.max(1, Math.ceil(route.points.length / 80)) === 0
              )
            ]
          : view.points
      )
    );

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as Element).closest("button, a")) return;
    drag.current = { x: event.clientX, y: event.clientY, id: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    drag.current = null;
    if (!start || start.id !== event.pointerId) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width && bounds.height)
      move(
        ((event.clientX - start.x) * MAP_WIDTH) / bounds.width,
        ((event.clientY - start.y) * MAP_HEIGHT) / bounds.height
      );
  }
  async function loadRoute() {
    if (!router || routing) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(12_000)]);
    setRouting(true);
    setRoute(null);
    setRouteStatus("Запрашиваем автомобильный маршрут…");
    try {
      const response = await fetch(router, {
        signal,
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer"
      });
      const result = await readBoundedRoute(response);
      if (abort.signal.aborted) return;
      if (!result) throw Error("ROUTE_INVALID");
      setRoute(result);
      setRouteStatus(
        "Маршрут рассчитан подключённым сервисом; не учитывает текущие пробки без соответствующих данных."
      );
      setCenter(
        fitMap([
          ...view.points,
          ...result.points.filter(
            (_, i) => i % Math.max(1, Math.ceil(result.points.length / 80)) === 0
          )
        ])
      );
    } catch {
      if (!abort.signal.aborted)
        setRouteStatus("Сервис не вернул маршрут. Расстояние и время неизвестны.");
    } finally {
      if (!abort.signal.aborted) setRouting(false);
    }
  }
  const routeSegments = route
    ? route.points.reduce<string[][]>(
        (parts, p) => {
          const projected = screenPoint(p, center);
          const segment = parts.at(-1)!;
          const prior = segment.at(-1)?.split(",").map(Number);
          const next = projected.x + "," + projected.y;
          if (prior && Math.abs(projected.x - prior[0]!) > MAP_WIDTH * 2) parts.push([next]);
          else segment.push(next);
          return parts;
        },
        [[]]
      )
    : [];
  const externalPoint =
    "https://www.openstreetmap.org/?mlat=" +
    point.latitude +
    "&mlon=" +
    point.longitude +
    "#map=12/" +
    point.latitude +
    "/" +
    point.longitude;
  return (
    <div className={styles.liveMap}>
      <p className={styles.muted}>
        Точки из ответа модели. Проверьте координаты по источникам перед использованием.
      </p>
      {!active ? (
        <div className={styles.result}>
          <span>
            Карта использует внешний источник подложки. При загрузке он получит IP-адрес браузера и
            запрошенную область. Не открывайте конфиденциальные места.
          </span>
          {config ? (
            <button
              type="button"
              className={styles.reset}
              onClick={() => {
                setActive(true);
                setTileError(false);
              }}
            >
              Загрузить карту · {tileOrigin}
            </button>
          ) : (
            <small>Картографическая подложка не настроена оператором.</small>
          )}
        </div>
      ) : (
        <>
          <div className={styles.mapToolbar} aria-label="Управление картой">
            <button
              type="button"
              onClick={() => zoomBy(1)}
              disabled={center.zoom >= 18}
              aria-label="Приблизить"
            >
              +
            </button>
            <button
              type="button"
              onClick={() => zoomBy(-1)}
              disabled={center.zoom <= 1}
              aria-label="Отдалить"
            >
              −
            </button>
            <button type="button" onClick={() => move(130, 0)} aria-label="Переместить карту влево">
              ←
            </button>
            <button
              type="button"
              onClick={() => move(-130, 0)}
              aria-label="Переместить карту вправо"
            >
              →
            </button>
            <button type="button" onClick={() => move(0, 100)} aria-label="Переместить карту вверх">
              ↑
            </button>
            <button type="button" onClick={() => move(0, -100)} aria-label="Переместить карту вниз">
              ↓
            </button>
            <button type="button" onClick={showAll}>
              Все точки
            </button>
            <button
              type="button"
              onClick={() => {
                setActive(false);
                setTileError(false);
              }}
            >
              Скрыть карту
            </button>
          </div>
          <div
            className={styles.mapViewport}
            onPointerDown={pointerDown}
            onPointerUp={pointerUp}
            onPointerCancel={() => {
              drag.current = null;
            }}
          >
            {config &&
              visibleTiles(center).map((tile) => {
                const src = config.template
                  .replaceAll("{z}", String(center.zoom))
                  .replaceAll("{x}", String(tile.x))
                  .replaceAll("{y}", String(tile.y));
                return (
                  <img
                    key={tile.key}
                    src={src}
                    alt=""
                    draggable={false}
                    referrerPolicy="origin"
                    onError={() => setTileError(true)}
                    className={styles.mapTile}
                    style={{
                      left: (tile.left / MAP_WIDTH) * 100 + "%",
                      top: (tile.top / MAP_HEIGHT) * 100 + "%",
                      width: (256 / MAP_WIDTH) * 100 + "%",
                      height: (256 / MAP_HEIGHT) * 100 + "%"
                    }}
                  />
                );
              })}
            <svg
              viewBox={"0 0 " + MAP_WIDTH + " " + MAP_HEIGHT}
              className={styles.mapOverlay}
              aria-hidden="true"
            >
              {routeSegments.map((points, i) => (
                <polyline
                  key={i}
                  points={points.join(" ")}
                  fill="none"
                  stroke="#1469cc"
                  strokeWidth="4"
                  strokeLinejoin="round"
                />
              ))}
            </svg>
            {view.points.map((p, i) => {
              const pos = screenPoint(p, center);
              if (pos.x < 0 || pos.x > MAP_WIDTH || pos.y < 0 || pos.y > MAP_HEIGHT) return null;
              return (
                <button
                  type="button"
                  key={i}
                  className={styles.mapPin}
                  aria-label={p.label}
                  aria-pressed={i === selected}
                  style={{
                    left: (pos.x / MAP_WIDTH) * 100 + "%",
                    top: (pos.y / MAP_HEIGHT) * 100 + "%"
                  }}
                  onClick={() => setSelected(i)}
                >
                  {i + 1}
                </button>
              );
            })}
            <div className={styles.mapAttribution}>
              {config?.attribution} ·{" "}
              <a
                href="https://www.openstreetmap.org/copyright"
                target="_blank"
                rel="noopener noreferrer"
              >
                Лицензия OSM
              </a>
            </div>
          </div>
          {tileError && (
            <p role="status">Часть подложки недоступна. Можно открыть карту отдельно.</p>
          )}
        </>
      )}
      <div className={styles.mapToolbar}>
        {view.points.map((p, i) => (
          <button
            key={i}
            type="button"
            aria-pressed={selected === i}
            onClick={() => {
              setSelected(i);
              setCenter((old) => ({ ...p, zoom: Math.max(old.zoom, 11) }));
            }}
          >
            {i + 1}. {p.label}
          </button>
        ))}
      </div>
      <p>
        {point.label} · {fmt(point.latitude)}°, {fmt(point.longitude)}° ·{" "}
        <a href={externalPoint} target="_blank" rel="noopener noreferrer">
          Открыть на OpenStreetMap
        </a>
      </p>
      {view.connect && view.points.length > 1 && (
        <>
          {router && (
            <button
              type="button"
              className={styles.reset}
              disabled={routing}
              onClick={() => void loadRoute()}
            >
              Рассчитать маршрут · передать координаты {router.origin}
            </button>
          )}
          {routeStatus && <p role="status">{routeStatus}</p>}
          {route && (
            <div className={styles.result}>
              <strong>
                {fmt(route.distance / 1000)} км · {fmt(route.duration / 60)} мин
              </strong>
              <small>Данные маршрутизатора, автомобильный профиль.</small>
            </div>
          )}
          {view.points.length === 2 && (
            <a
              href={
                "https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=" +
                encodeURIComponent(view.points.map((p) => p.latitude + "," + p.longitude).join(";"))
              }
              target="_blank"
              rel="noopener noreferrer"
            >
              Построить маршрут на OpenStreetMap
            </a>
          )}
          {!router && (
            <p className={styles.muted}>
              Встроенный маршрутизатор не настроен. Дорожное расстояние и время не вычисляются.
            </p>
          )}
        </>
      )}
      <small>
        <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener noreferrer">
          Сообщить об ошибке карты
        </a>
      </small>
    </div>
  );
}
