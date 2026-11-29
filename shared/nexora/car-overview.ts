/**
 * POSTV6-CAR-01: content identity for the car route overview.
 *
 * The car overview used to cache its simplified line under
 * `tripId | pointCount | firstCoordinate | lastCoordinate`. Provider route ids repeat per
 * mode/alternative, so two routes with the same id, point count and endpoints but a
 * different middle reused the old drawing. The overview is now keyed on a revision
 * computed from every coordinate of the geometry, so any change of shape (alternative
 * selected, replan, reroute) produces a new key, whatever the provider id says.
 *
 * Pure: no React, no native modules. Loops are bounded by the geometry length, which
 * route-limits.ts already caps at ROUTE_LIMITS.maxVertices.
 */
import type { Coord } from "./domain";
import { coordBounds, simplifyForDisplay, type Bounds } from "./route-limits";

const f64 = new Float64Array(2);
const u32 = new Uint32Array(f64.buffer);

/**
 * Content revision of a geometry: two independent 32-bit hashes over the exact IEEE-754
 * bits of every coordinate, plus the length. Equal geometry gives an equal revision;
 * any changed coordinate gives a different one (collision odds about 2^-64). Empty
 * geometry gives "".
 */
export function geometryRevision(coords: readonly Coord[]): string {
  const n = coords.length;
  if (!n) return "";
  let h1 = 0x811c9dc5; // FNV-1a over 32-bit words
  let h2 = 0x9747b28c ^ n; // murmur3-style mix
  for (let i = 0; i < n; i++) {
    const c = coords[i];
    f64[0] = c ? c[0] : NaN;
    f64[1] = c ? c[1] : NaN;
    for (let w = 0; w < 4; w++) {
      const word = u32[w];
      h1 = Math.imul(h1 ^ word, 0x01000193);
      let k = Math.imul(word, 0xcc9e2d51);
      k = (k << 15) | (k >>> 17);
      k = Math.imul(k, 0x1b873593);
      h2 ^= k;
      h2 = (h2 << 13) | (h2 >>> 19);
      h2 = (Math.imul(h2, 5) + 0xe6546b64) | 0;
    }
  }
  h2 ^= h2 >>> 16;
  h2 = Math.imul(h2, 0x85ebca6b);
  h2 ^= h2 >>> 13;
  const hex = (h: number) => (h >>> 0).toString(16).padStart(8, "0");
  return `${n}:${hex(h1)}${hex(h2)}`;
}

/**
 * Revision for a route's geometry array, computed once per array. A route object keeps
 * the same geometry array across GPS/progress updates, so those updates cost a lookup,
 * not a pass over the route. A new route (alternative, replan, reroute) is a new array
 * and is hashed once.
 */
const revisions = new WeakMap<readonly Coord[], string>();
export function routeGeometryRevision(coords: readonly Coord[]): string {
  let r = revisions.get(coords);
  if (r === undefined) {
    r = geometryRevision(coords);
    revisions.set(coords, r);
  }
  return r;
}

export interface CarOverview {
  revision: string;
  line: Coord[];
  bounds: Bounds | null;
}

const EMPTY: CarOverview = { revision: "", line: [], bounds: null };

/**
 * The car map screen's overview cache. `get` re-simplifies only when the geometry
 * revision changes; with the same revision it returns the same overview object, so
 * position updates on an unchanged route do no geometry work.
 */
export function createCarOverviewCache(
  simplify: (coords: readonly Coord[]) => Coord[] = simplifyForDisplay,
) {
  let current = EMPTY;
  return {
    get(revision: string, geometry: readonly Coord[]): CarOverview {
      if (!revision || !geometry.length) {
        current = EMPTY;
        return current;
      }
      if (revision === current.revision) return current;
      const line = simplify(geometry);
      current = { revision, line, bounds: coordBounds(line) };
      return current;
    },
  };
}
