import { describe, expect, it } from "vitest";
import {
  fitMap,
  project,
  unproject,
  visibleTiles,
  panMap,
  screenPoint,
  parseRoadRoute,
  routeUrl
} from "./visual-map-core";

describe("cartographic math", () => {
  it("round-trips coordinates and bounds visible tile fetches", () => {
    const point = { latitude: 55.75, longitude: 37.62 };
    const pixel = project(point, 12);
    const result = unproject(pixel.x, pixel.y, 12);
    expect(result.latitude).toBeCloseTo(point.latitude, 7);
    expect(result.longitude).toBeCloseTo(point.longitude, 7);
    const center = fitMap([point]);
    expect(visibleTiles(center).length).toBeLessThanOrEqual(12);
    expect(panMap(center, 100, 0).longitude).toBeLessThan(center.longitude);
  });
  it("fits points across the date line without forcing a world view", () => {
    const points = [
      { latitude: 0, longitude: 179 },
      { latitude: 0, longitude: -179 }
    ];
    const center = fitMap(points);
    expect(center.zoom).toBeGreaterThan(5);
    expect(Math.abs(center.longitude)).toBeCloseTo(180, 5);
    for (const point of points) expect(screenPoint(point, center).x).toBeGreaterThan(0);
  });
  it("rejects unconfigured origins and malformed route data", () => {
    const points = [
      { latitude: 55, longitude: 37 },
      { latitude: 56, longitude: 38 }
    ];
    expect(routeUrl("http://router.example", points)).toBeNull();
    expect(routeUrl("https://router.example/?key=x", points)).toBeNull();
    expect(routeUrl("https://router.example", points)?.pathname).toContain("37.000000,55.000000");
    expect(parseRoadRoute({ code: "NoRoute", routes: [] })).toBeNull();
    expect(parseRoadRoute({ code: "Ok", routes: [{ distance: -1, duration: 100 }] })).toBeNull();
    expect(
      parseRoadRoute({
        code: "Ok",
        routes: [
          {
            distance: 1000,
            duration: 120,
            geometry: {
              type: "LineString",
              coordinates: [
                [37, 55],
                [38, 56]
              ]
            }
          }
        ]
      })
    ).toMatchObject({ distance: 1000, duration: 120, points });
  });
});
