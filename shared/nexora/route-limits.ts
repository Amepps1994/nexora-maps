/**
 * V6-CAR-01: bounded route geometry handling.
 *
 * Provider routes and steps had no maximum size, and the car overview used
 * `Math.min(...coords)`, whose argument count is limited by the JS engine's stack. The
 * exact limit differs by engine (the Node figure says nothing about Hermes), so nothing
 * here spreads a route-sized array into a call: reductions are plain loops, and payloads
 * are checked against declared limits before they are used.
 */
import { validateCoord, type Coord } from "./domain";

export const ROUTE_LIMITS = {
  /** Largest provider reply body read for routing. A full-overview UK cross-country
   * OSRM reply with steps is well under 2 MB; 8 MB leaves headroom for alternatives. */
  maxReplyBytes: 8 * 1024 * 1024,
  /** Vertices in one route's geometry. */
  maxVertices: 100_000,
  /** Steps across all legs of one route. */
  maxSteps: 5_000,
  /** Legs in one route: origin + up to 3 stops + destination is 4; allow headroom. */
  maxLegs: 10,
} as const;

/** Car overview drawing: at most this many points, within this error of the real line. */
export const DISPLAY_SIMPLIFY = {
  maxPoints: 1_500,
  /** Declared error budget: no kept point is moved, and no dropped vertex lies farther
   * than this from the simplified line (before the point cap forces a coarser pass). */
  toleranceM: 5,
} as const;

export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

/** Bounding box of valid coordinates, by loop. Null when there are none. */
export function coordBounds(coords: readonly Coord[]): Bounds | null {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const c = coords[i];
    if (!validateCoord(c)) continue;
    if (c[0] < minX) minX = c[0];
    if (c[0] > maxX) maxX = c[0];
    if (c[1] < minY) minY = c[1];
    if (c[1] > maxY) maxY = c[1];
  }
  return minX === Infinity ? null : { minX, maxX, minY, maxY };
}

/** Minimum of a numeric list by loop (Infinity when empty). */
export function minOf(values: readonly number[]): number {
  let m = Infinity;
  for (let i = 0; i < values.length; i++) if (values[i] < m) m = values[i];
  return m;
}

/** Maximum of a numeric list by loop (-Infinity when empty). */
export function maxOf(values: readonly number[]): number {
  let m = -Infinity;
  for (let i = 0; i < values.length; i++) if (values[i] > m) m = values[i];
  return m;
}

/** Is a route payload (client or server side) inside the declared limits? */
export function routeWithinLimits(route: {
  geometry?: unknown;
  steps?: unknown;
  legs?: unknown;
}): boolean {
  const g = route.geometry;
  const st = route.steps;
  if (!Array.isArray(g) || g.length < 2 || g.length > ROUTE_LIMITS.maxVertices) return false;
  if (!Array.isArray(st) || st.length > ROUTE_LIMITS.maxSteps) return false;
  if (route.legs !== undefined && (!Array.isArray(route.legs) || route.legs.length > ROUTE_LIMITS.maxLegs))
    return false;
  for (let i = 0; i < g.length; i++) if (!validateCoord(g[i])) return false;
  return true;
}

/**
 * Simplify a line for static display (Douglas-Peucker on a local equirectangular projection,
 * iterative so a long route cannot overflow the stack). Keeps the first and last points.
 * If more than `maxPoints` remain, the tolerance doubles until it fits, so the result is
 * always bounded; the error is then larger than `toleranceM` but the shape stays faithful.
 * Invalid coordinates are skipped.
 */
export function simplifyForDisplay(
  coords: readonly Coord[],
  toleranceM: number = DISPLAY_SIMPLIFY.toleranceM,
  maxPoints: number = DISPLAY_SIMPLIFY.maxPoints,
): Coord[] {
  const pts: Coord[] = [];
  for (let i = 0; i < coords.length; i++) if (validateCoord(coords[i])) pts.push(coords[i]);
  if (pts.length <= 2) return pts.map((c) => [c[0], c[1]]);
  const b = coordBounds(pts)!;
  const k = Math.cos((((b.minY + b.maxY) / 2) * Math.PI) / 180);
  const mPerDeg = 111_320;
  const xs = new Float64Array(pts.length);
  const ys = new Float64Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    xs[i] = (pts[i][0] - b.minX) * k * mPerDeg;
    ys[i] = (pts[i][1] - b.minY) * mPerDeg;
  }
  const limit = Math.max(2, Math.floor(maxPoints));
  let tol = Math.max(0, toleranceM);
  for (let attempt = 0; attempt < 40; attempt++) {
    const keep = dpMask(xs, ys, tol);
    let count = 0;
    for (let i = 0; i < keep.length; i++) if (keep[i]) count++;
    if (count <= limit || attempt === 39) {
      const out: Coord[] = [];
      for (let i = 0; i < pts.length; i++) if (keep[i]) out.push([pts[i][0], pts[i][1]]);
      return out;
    }
    tol = tol > 0 ? tol * 2 : 1;
  }
  return [pts[0], pts[pts.length - 1]];
}

function dpMask(xs: Float64Array, ys: Float64Array, tol: number): Uint8Array {
  const n = xs.length;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: number[] = [0, n - 1];
  const tol2 = tol * tol;
  while (stack.length) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    let worst = -1;
    let worstD = tol2;
    const ax = xs[start];
    const ay = ys[start];
    const dx = xs[end] - ax;
    const dy = ys[end] - ay;
    const len2 = dx * dx + dy * dy;
    for (let i = start + 1; i < end; i++) {
      let px = xs[i] - ax;
      let py = ys[i] - ay;
      if (len2 > 0) {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        px -= t * dx;
        py -= t * dy;
      }
      const d = px * px + py * py;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      if (worst - start > 1) stack.push(start, worst);
      if (end - worst > 1) stack.push(worst, end);
    }
  }
  return keep;
}
