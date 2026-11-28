import { haversineM, type Coord } from "./domain";

/**
 * 3D / 2D map view (MAP-3D, GEO-003). Both online views are the MapLibre page
 * (/api/nexora/map3d) over OpenFreeMap vector tiles: 3D with extruded buildings, 2D flat
 * and north-up (`?view=2d`). The Leaflet page (/api/nexora/map) is kept for the offline
 * London pack and as a last resort when MapLibre cannot run (no WebGL, OpenFreeMap down);
 * only that last resort uses OpenStreetMap's raster tiles. All free, no key.
 */
export type MapView = "2d" | "3d";

/** Which page draws the map: MapLibre (vector), the Leaflet raster page, or the offline pack. */
export type MapEngine = "vector" | "raster" | "offline";

/** Why the MapLibre page could not be used: no WebGL, or the style or tiles would not load. */
export type VectorUnavailable = "webgl" | "load";

/** Anything other than "3d" (old saves, bad data) means the flat map. */
export function normaliseMapView(value: unknown): MapView {
  return value === "3d" ? "3d" : "2d";
}

export type MapViewResolution = {
  view: MapView;
  engine: MapEngine;
  /** Plain-language reason when 3D was asked for but the flat map is shown. */
  reason?: string;
};

/**
 * Which map page to load. 3D needs the online vector tiles and WebGL, so the offline
 * pack and devices without WebGL always get a flat map, with a reason the UI can show.
 * When MapLibre fails, both views fall back to the Leaflet raster page.
 */
export function resolveMapView(opts: {
  requested: MapView;
  offline: boolean;
  vectorUnavailable?: VectorUnavailable | null;
}): MapViewResolution {
  const want3d = opts.requested === "3d";
  if (opts.offline)
    return {
      view: "2d",
      engine: "offline",
      ...(want3d && {
        reason: "3D needs an internet connection. Showing the flat offline map.",
      }),
    };
  if (opts.vectorUnavailable === "webgl")
    return {
      view: "2d",
      engine: "raster",
      ...(want3d && {
        reason: "This device cannot draw the 3D map. Showing the flat map.",
      }),
    };
  if (opts.vectorUnavailable === "load")
    return {
      view: "2d",
      engine: "raster",
      ...(want3d && { reason: "The 3D map could not load. Showing the flat map." }),
    };
  return { view: want3d ? "3d" : "2d", engine: "vector" };
}

/** URL of the online map page for a resolution (the offline pack is inline HTML instead). */
export function mapPageUrl(
  apiBase: string,
  resolved: MapViewResolution,
  attempt: number,
): string {
  if (resolved.engine !== "vector")
    return `${apiBase}/api/nexora/map?attempt=${attempt}`;
  const flat = resolved.view === "2d" ? "view=2d&" : "";
  return `${apiBase}/api/nexora/map3d?${flat}attempt=${attempt}`;
}

const toRad = (d: number) => (d * Math.PI) / 180;
const toDeg = (r: number) => (r * 180) / Math.PI;

/** Initial compass bearing from a to b, in degrees clockwise from north (0 to 360). */
export function bearing(a: Coord, b: Coord): number {
  const [lon1, lat1] = [toRad(a[0]), toRad(a[1])];
  const [lon2, lat2] = [toRad(b[0]), toRad(b[1])];
  const y = Math.sin(lon2 - lon1) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(lon2 - lon1);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** A route with the distance travelled at each vertex, built once per route. */
export type HeadingIndex = {
  route: readonly Coord[];
  cumulativeM: number[];
  totalM: number;
};

export function headingIndex(
  route: readonly Coord[] | undefined,
): HeadingIndex | null {
  if (!route || route.length < 2) return null;
  const cumulativeM = [0];
  for (let i = 1; i < route.length; i++)
    cumulativeM.push(cumulativeM[i - 1] + haversineM(route[i - 1], route[i]));
  const totalM = cumulativeM[cumulativeM.length - 1];
  return totalM > 0 ? { route, cumulativeM, totalM } : null;
}

/**
 * Index of the segment that contains `alongM` metres along the route. At a vertex the
 * segment ahead wins, and zero-length segments (repeated points) are skipped.
 */
export function segmentAt(index: HeadingIndex, alongM: number): number {
  const c = index.cumulativeM;
  const d = Math.max(0, Math.min(index.totalM, alongM));
  // Last vertex whose distance is <= d (binary search), so a vertex belongs to the road ahead.
  let lo = 0,
    hi = c.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c[mid] <= d) lo = mid;
    else hi = mid - 1;
  }
  let i = lo;
  while (i < c.length - 2 && c[i + 1] - c[i] === 0) i++;
  while (i > 0 && c[i + 1] - c[i] === 0) i--;
  return i;
}

/**
 * V4-MAP-03: direction of travel for the 3D camera. Taken from the segment the trip has
 * reached (`progress`, the fraction of the route travelled that guidance has matched),
 * not from whichever segment happens to be nearest, so loops, out-and-back legs and
 * parallel carriageways do not flip the camera. Undefined without a usable route.
 */
export function headingAlong(
  index: HeadingIndex | null,
  progress: number | null | undefined,
): number | undefined {
  if (!index || progress == null || !Number.isFinite(progress)) return undefined;
  const i = segmentAt(index, progress * index.totalM);
  return bearing(index.route[i], index.route[i + 1]);
}
