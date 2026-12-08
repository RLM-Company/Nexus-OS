/** Web Mercator and OSRM response handling, independent of React or a provider. */
export type GeoPoint = { latitude: number; longitude: number };
export type MapCenter = GeoPoint & { zoom: number };
export type RoadRoute = { points: GeoPoint[]; distance: number; duration: number };
export const MAP_WIDTH = 620;
export const MAP_HEIGHT = 340;
const MAX_LAT = 85.05112878;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const wrap = (n: number, limit: number) => ((n % limit) + limit) % limit;
export const worldSize = (zoom: number) => 256 * 2 ** zoom;

export function project(point: GeoPoint, zoom: number) {
  const size = worldSize(zoom);
  const rad = (clamp(point.latitude, -MAX_LAT, MAX_LAT) * Math.PI) / 180;
  return {
    x: ((point.longitude + 180) / 360) * size,
    y: (0.5 - Math.log(Math.tan(Math.PI / 4 + rad / 2)) / (2 * Math.PI)) * size
  };
}

export function unproject(x: number, y: number, zoom: number): GeoPoint {
  const size = worldSize(zoom);
  return {
    latitude: clamp(
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * clamp(y, 0, size)) / size))) * 180) / Math.PI,
      -MAX_LAT,
      MAX_LAT
    ),
    longitude: (wrap(x, size) / size) * 360 - 180
  };
}

export function screenPoint(point: GeoPoint, center: MapCenter) {
  const p = project(point, center.zoom);
  const origin = project(center, center.zoom);
  const size = worldSize(center.zoom);
  return {
    x: wrap(p.x - origin.x + size / 2, size) - size / 2 + MAP_WIDTH / 2,
    y: p.y - origin.y + MAP_HEIGHT / 2
  };
}

export function fitMap(points: readonly GeoPoint[]): MapCenter {
  if (!points.length) return { latitude: 0, longitude: 0, zoom: 2 };
  if (points.length === 1) return { ...points[0]!, zoom: 12 };
  // Find the shortest longitude interval by removing the largest circular gap.
  const sorted = points.map((p) => wrap(p.longitude + 180, 360)).sort((a, b) => a - b);
  let largestGap = -1;
  let start = sorted[0]!;
  for (let i = 0; i < sorted.length; i++) {
    const next = sorted[(i + 1) % sorted.length]! + (i === sorted.length - 1 ? 360 : 0);
    const gap = next - sorted[i]!;
    if (gap > largestGap) {
      largestGap = gap;
      start = next;
    }
  }
  const span = 360 - largestGap;
  const longitude = wrap(start + span / 2, 360) - 180;
  const ys = points.map((p) => project(p, 0).y);
  const midpointY = (Math.min(...ys) + Math.max(...ys)) / 2;
  const latitude = unproject(128, midpointY, 0).latitude;
  for (let zoom = 12; zoom >= 1; zoom--) {
    const center = { latitude, longitude, zoom };
    if (
      points.every((point) => {
        const p = screenPoint(point, center);
        return p.x >= 40 && p.x <= MAP_WIDTH - 40 && p.y >= 40 && p.y <= MAP_HEIGHT - 40;
      })
    )
      return center;
  }
  return { latitude, longitude, zoom: 1 };
}

export function visibleTiles(center: MapCenter) {
  const origin = project(center, center.zoom);
  const left = origin.x - MAP_WIDTH / 2;
  const top = origin.y - MAP_HEIGHT / 2;
  const count = 2 ** center.zoom;
  const tiles: { x: number; y: number; left: number; top: number; key: string }[] = [];
  for (
    let row = Math.max(0, Math.floor(top / 256));
    row <= Math.min(count - 1, Math.floor((top + MAP_HEIGHT - 1) / 256));
    row++
  ) {
    for (let col = Math.floor(left / 256); col <= Math.floor((left + MAP_WIDTH - 1) / 256); col++) {
      tiles.push({
        x: wrap(col, count),
        y: row,
        left: col * 256 - left,
        top: row * 256 - top,
        key: center.zoom + ":" + col + ":" + row
      });
    }
  }
  return tiles;
}

export function panMap(center: MapCenter, dx: number, dy: number): MapCenter {
  const p = project(center, center.zoom);
  return { ...unproject(p.x - dx, p.y - dy, center.zoom), zoom: center.zoom };
}

/** Routing is configured by the operator, never supplied by a model or a chat message. */
export function routeUrl(origin: string, points: readonly GeoPoint[]): URL | null {
  try {
    const url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      points.length < 2 ||
      points.length > 25
    )
      return null;
    if (
      points.some(
        (p) =>
          !Number.isFinite(p.latitude) ||
          !Number.isFinite(p.longitude) ||
          Math.abs(p.latitude) > MAX_LAT ||
          Math.abs(p.longitude) > 180
      )
    )
      return null;
    url.pathname =
      "/route/v1/driving/" +
      points.map((p) => p.longitude.toFixed(6) + "," + p.latitude.toFixed(6)).join(";");
    url.search = "overview=simplified&geometries=geojson&steps=false&alternatives=false";
    return url;
  } catch {
    return null;
  }
}

function dict(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
export function parseRoadRoute(raw: unknown): RoadRoute | null {
  if (!dict(raw) || raw.code !== "Ok" || !Array.isArray(raw.routes)) return null;
  const route: unknown = raw.routes[0];
  if (
    !dict(route) ||
    typeof route.distance !== "number" ||
    !Number.isFinite(route.distance) ||
    route.distance < 0 ||
    typeof route.duration !== "number" ||
    !Number.isFinite(route.duration) ||
    route.duration < 0 ||
    !dict(route.geometry) ||
    route.geometry.type !== "LineString" ||
    !Array.isArray(route.geometry.coordinates) ||
    route.geometry.coordinates.length < 2 ||
    route.geometry.coordinates.length > 10_000
  )
    return null;
  const points: GeoPoint[] = [];
  for (const pair of route.geometry.coordinates as unknown[]) {
    if (
      !Array.isArray(pair) ||
      pair.length !== 2 ||
      typeof pair[0] !== "number" ||
      typeof pair[1] !== "number" ||
      !Number.isFinite(pair[0]) ||
      !Number.isFinite(pair[1]) ||
      Math.abs(pair[0]) > 180 ||
      Math.abs(pair[1]) > MAX_LAT
    )
      return null;
    points.push({ longitude: pair[0], latitude: pair[1] });
  }
  return { points, distance: route.distance, duration: route.duration };
}

export async function readBoundedRoute(response: Response): Promise<RoadRoute | null> {
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let body = "";
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      total += result.value.byteLength;
      if (total > 512_000) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(result.value, { stream: true });
    }
    body += decoder.decode();
    return parseRoadRoute(JSON.parse(body) as unknown);
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
