/**
 * V6-CAP-01: one place for what this backend says about itself and its map stack. Before this,
 * /api/nexora/capabilities said `version: "0.1.0"` and "OSM interactive raster / Leaflet" long
 * after the normal map moved to MapLibre + OpenFreeMap, and the server's upstream requests
 * (routing, TfL, places) named the app as 0.1 or 1.2.
 *
 * Three different versions, kept apart:
 * - API contract: the shape of this server's JSON. Bump API_CONTRACT_VERSION on a breaking
 *   change; additive fields do not bump it.
 * - Backend build: the commit this server was built from. Render sets RENDER_GIT_COMMIT on every
 *   deploy; NEXORA_BUILD_COMMIT overrides it for other hosts. Anything else is "unknown".
 * - App version: each installed app reports its own (Settings > About, shared/nexora/app-identity).
 *   The server does not know or claim it.
 *
 * Nothing here is secret or per-user: no keys, hostnames of private services or request data.
 */
import { APP_HOMEPAGE } from "../../shared/nexora/app-identity";
import { OPENFREEMAP_ORIGIN } from "./map3d-document";

export const API_CONTRACT_VERSION = 1;

type Env = Record<string, string | undefined>;

/** First 7 characters of the deployed commit, or "unknown". */
export function backendBuild(env: Env = process.env): string {
  const raw = (env.NEXORA_BUILD_COMMIT || env.RENDER_GIT_COMMIT || "").trim();
  return /^[0-9a-f]{7,40}$/i.test(raw) ? raw.slice(0, 7).toLowerCase() : "unknown";
}

/**
 * User agent for this server's own upstream calls (routing, TfL, Overpass, LocationIQ). It names
 * the backend, its contract and build, and a contact page, as OSM-family services ask; it
 * carries nothing about the person making the request.
 */
export function serverUserAgent(env: Env = process.env): string {
  return `NEXORA-Maps-API/${API_CONTRACT_VERSION} (+${APP_HOMEPAGE}; build ${backendBuild(env)})`;
}

/** Versions of the vendored map libraries (server/nexora/map-assets/THIRD_PARTY_NOTICES.md). */
export const MAP_LIBRARIES = {
  maplibre: "5.24.1",
  leaflet: "1.9.4",
  protomapsLeaflet: "5.1.0",
  pmtiles: "4.5.0",
} as const;

/** What the app's map pages actually use, in the order the app tries them. */
export const MAP_RENDERERS = {
  primary: {
    page: "/api/nexora/map3d",
    renderer: `MapLibre GL JS ${MAP_LIBRARIES.maplibre}`,
    data: "OpenFreeMap vector tiles (OpenStreetMap data)",
    dataOrigin: OPENFREEMAP_ORIGIN,
    views: ["2d", "3d"],
    needs: "WebGL",
  },
  fallback: {
    page: "/api/nexora/map",
    renderer: `Leaflet ${MAP_LIBRARIES.leaflet}`,
    data: "OpenStreetMap raster tiles (tile.openstreetmap.org)",
    views: ["2d"],
    when: "MapLibre cannot run on the device (no WebGL) or fails to load",
  },
  offline: {
    renderer: `Leaflet ${MAP_LIBRARIES.leaflet} + protomaps-leaflet ${MAP_LIBRARIES.protomapsLeaflet} (PMTiles ${MAP_LIBRARIES.pmtiles})`,
    data: "downloaded London pack, drawn on the device",
    views: ["2d"],
    when: "an offline region is installed and preferred, or the online map fails",
  },
} as const;

/** One line for humans reading /api/nexora/capabilities. */
export const MAP_SUMMARY =
  `${MAP_RENDERERS.primary.renderer} with OpenFreeMap vector tiles (2D and 3D); ` +
  `${MAP_RENDERERS.fallback.renderer} with OpenStreetMap raster tiles as fallback; ` +
  "offline London pack drawn on the device";
