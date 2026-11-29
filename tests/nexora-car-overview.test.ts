/**
 * POSTV6-CAR-01: the car overview cache follows route content, not the provider id.
 * Exercises the same seam CarMapScreen uses: buildCarGuidance -> guidance bus ->
 * createCarOverviewCache().get(snapshot.geometryRevision, snapshot.geometry).
 * Native car-host rendering is a separate device check.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Coord, Route } from "../shared/nexora/domain";
import { buildCarGuidance, type CarGuidanceSnapshot } from "../shared/nexora/car-guidance";
import {
  createCarOverviewCache,
  geometryRevision,
  routeGeometryRevision,
} from "../shared/nexora/car-overview";
import {
  coordBounds,
  DISPLAY_SIMPLIFY,
  ROUTE_LIMITS,
  simplifyForDisplay,
} from "../shared/nexora/route-limits";
import {
  publishCarGuidance,
  resetCarGuidanceBus,
  subscribeCarGuidance,
} from "../lib/car/guidance-bus";

const route = (geometry: Coord[], id = "osrm-driving-0"): Route => ({
  id,
  geometry,
  distanceM: 1000,
  durationS: 200,
  steps: [],
  source: "OSRM",
  generatedAt: "2026-11-29T00:00:00Z",
  demo: false,
  reliability: null,
  costGBP: null,
  complexity: null,
  feasible: true,
});

// Fixture A/B: same provider id, same point count, same endpoints, different middle.
const A: Coord[] = [
  [-0.124, 51.53],
  [-0.124, 51.5264],
  [-0.1182, 51.5246],
];
const B: Coord[] = [
  [-0.124, 51.53],
  [-0.13, 51.528],
  [-0.1182, 51.5246],
];

const snap = (r: Route | null, position: [number, number] | null = null) =>
  buildCarGuidance({
    state: "navigating",
    route: r,
    progress: 0.2,
    paused: false,
    muted: false,
    metric: true,
    position,
    now: 0,
  });

const longRoute = (n: number, wiggle = 0): Coord[] =>
  Array.from({ length: n }, (_, i) => [
    -1 + i * 1e-5,
    51.4 + Math.sin(i / 50) * 1e-3 + (i === Math.floor(n / 2) ? wiggle : 0),
  ]);

describe("car overview identity (POSTV6-CAR-01)", () => {
  beforeEach(() => resetCarGuidanceBus());

  it("fixture A/B would have collided under the old partial key", () => {
    const old = (s: CarGuidanceSnapshot) => {
      const g = s.geometry;
      return `${s.tripId}|${g.length}|${g[0]}|${g[g.length - 1]}`;
    };
    expect(old(snap(route(A)))).toBe(old(snap(route(B))));
    expect(snap(route(A)).geometryRevision).not.toBe(snap(route(B)).geometryRevision);
  });

  it("route B after route A (same id, count, endpoints) refreshes the overview", () => {
    const cache = createCarOverviewCache();
    const a = snap(route(A));
    const b = snap(route(B));
    const oa = cache.get(a.geometryRevision, a.geometry);
    const ob = cache.get(b.geometryRevision, b.geometry);
    expect(ob).not.toBe(oa);
    expect(ob.line).toEqual(simplifyForDisplay(B));
    expect(ob.line).toContainEqual([-0.13, 51.528]);
    expect(ob.line).not.toContainEqual([-0.124, 51.5264]);
    expect(ob.bounds).toEqual(coordBounds(ob.line));
  });

  it("the guidance bus republishes B after A so the car screen sees the new route", () => {
    const seen: CarGuidanceSnapshot[] = [];
    const off = subscribeCarGuidance((s) => seen.push(s));
    publishCarGuidance(snap(route(A)));
    publishCarGuidance(snap(route(B)));
    off();
    expect(seen).toHaveLength(2);
    expect(seen[1].geometry[1]).toEqual([-0.13, 51.528]);
  });

  it("follows alternatives, replans and reroutes even when provider ids repeat", () => {
    const simplify = vi.fn(simplifyForDisplay);
    const cache = createCarOverviewCache(simplify);
    const draw = (r: Route) => {
      const s = snap(r);
      return cache.get(s.geometryRevision, s.geometry);
    };
    const alt0 = route(longRoute(500), "osrm-driving-0");
    const alt1 = route(longRoute(500, 2e-3), "osrm-driving-0"); // same id, different middle
    const first = draw(alt0);
    const second = draw(alt1);
    expect(second).not.toBe(first);
    // Back to the first alternative: redrawn again, not stuck on alt1.
    expect(draw(alt0).line).toEqual(first.line);
    // A reroute from the same provider again reuses id "osrm-driving-0".
    const reroute = route(longRoute(500, -2e-3), "osrm-driving-0");
    expect(draw(reroute).line).not.toEqual(first.line);
    expect(simplify).toHaveBeenCalledTimes(4);
    // A replan that returns identical content is the same drawing: no extra work.
    draw(route(longRoute(500, -2e-3), "osrm-driving-0"));
    expect(simplify).toHaveBeenCalledTimes(4);
  });

  it("GPS updates on an unchanged large route do not resimplify", () => {
    const simplify = vi.fn(simplifyForDisplay);
    const cache = createCarOverviewCache(simplify);
    const r = route(longRoute(ROUTE_LIMITS.maxVertices));
    const seen: CarGuidanceSnapshot[] = [];
    const off = subscribeCarGuidance((s) => seen.push(s));
    let last;
    for (let i = 0; i < 50; i++) {
      publishCarGuidance(snap(r, [-1 + i * 1e-4, 51.4]));
      const s = seen[seen.length - 1];
      last = cache.get(s.geometryRevision, s.geometry);
    }
    off();
    expect(seen.length).toBe(50); // every position update reached the screen
    expect(simplify).toHaveBeenCalledTimes(1);
    expect(seen[49].position).toEqual([-1 + 49 * 1e-4, 51.4]);
    // Declared limits and bounds are kept.
    expect(last!.line.length).toBeLessThanOrEqual(DISPLAY_SIMPLIFY.maxPoints);
    expect(last!.bounds).toEqual(coordBounds(last!.line));
  });

  it("hashes each route geometry array once across snapshots", () => {
    const g = longRoute(1000);
    const first = routeGeometryRevision(g);
    // Same array, same cached revision; a copy with the same content agrees.
    expect(routeGeometryRevision(g)).toBe(first);
    expect(geometryRevision(g.map((c) => [c[0], c[1]] as Coord))).toBe(first);
  });

  it("revision covers every coordinate and is empty for no route", () => {
    const base = longRoute(200);
    const rev = geometryRevision(base);
    for (const i of [0, 1, 99, 198, 199]) {
      const moved = base.map((c) => [c[0], c[1]] as Coord);
      moved[i] = [moved[i][0], moved[i][1] + 1e-9];
      expect(geometryRevision(moved)).not.toBe(rev);
    }
    expect(geometryRevision([])).toBe("");
    const s = snap(null);
    expect(s.geometryRevision).toBe("");
    const cache = createCarOverviewCache();
    expect(cache.get(s.geometryRevision, s.geometry)).toEqual({
      revision: "",
      line: [],
      bounds: null,
    });
  });
});
