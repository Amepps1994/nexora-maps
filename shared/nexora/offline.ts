import { z } from "zod";
import type { Coord, Place } from "./domain";

/**
 * Offline regions built only from openly licensed data:
 * - Map: Protomaps basemap tiles (PMTiles v3), derived from OpenStreetMap (ODbL 1.0).
 * - Search: a name index extracted from those same tiles (places, POIs, named streets).
 * Packs are produced by scripts/offline-region.mjs from a Protomaps daily build and are
 * served by our own API (or EXPO_PUBLIC_NEXORA_OFFLINE_BASE_URL). The app never
 * bulk-downloads tile.openstreetmap.org, which its tile usage policy forbids.
 */
export const OFFLINE_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors (ODbL) &middot; <a href="https://protomaps.com">Protomaps</a>';
export const OFFLINE_ATTRIBUTION_TEXT =
  "© OpenStreetMap contributors (ODbL) · Protomaps";

export const OFFLINE_PACK_FILES = ["tiles.pmtiles", "search.json"] as const;
export type OfflinePackFile = (typeof OFFLINE_PACK_FILES)[number];
/** Map shell assets copied into each pack so the map opens with no network at all. */
export const OFFLINE_SHELL_ASSETS = [
  "leaflet.js",
  "leaflet.css",
  "pmtiles.js",
  "protomaps-leaflet.js",
] as const;

export type OfflineRegionDef = {
  id: string;
  name: string;
  /** [west, south, east, north] */
  bbox: [number, number, number, number];
  minZoom: number;
  /** Highest zoom stored. The renderer over-zooms beyond it. */
  maxZoom: number;
};

export const OFFLINE_REGIONS: OfflineRegionDef[] = [
  {
    id: "london",
    name: "Greater London",
    bbox: [-0.5103, 51.2868, 0.334, 51.6919],
    minZoom: 0,
    maxZoom: 14,
  },
];

export const offlineRegionId = z
  .string()
  .regex(/^[a-z0-9-]{1,40}$/)
  .refine((id) => OFFLINE_REGIONS.some((r) => r.id === id));

export const packManifestSchema = z.object({
  version: z.literal(1),
  region: z.string(),
  name: z.string(),
  bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  maxZoom: z.number().int().min(0).max(16),
  builtAt: z.string(),
  /** Protomaps build the tiles were extracted from, e.g. 20261126.pmtiles. */
  source: z.string(),
  licence: z.string(),
  attribution: z.string(),
  files: z.record(
    z.string(),
    z.object({
      bytes: z.number().int().positive(),
      /** Lowercase hex sha256 of the whole file, written by scripts/offline-region.mjs. */
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    }),
  ),
  searchEntries: z.number().int().min(0),
});
export type PackManifest = z.infer<typeof packManifestSchema>;

/** [name, kind, lon, lat] — kept as tuples so a London index stays a few MB. */
export type OfflineIndexEntry = [string, string, number, number];
export const searchIndexSchema = z.object({
  version: z.literal(1),
  region: z.string(),
  attribution: z.string(),
  entries: z.array(
    z.tuple([z.string().min(1), z.string(), z.number(), z.number()]),
  ),
});
export type OfflineSearchIndex = z.infer<typeof searchIndexSchema>;

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const KIND_LABEL: Record<string, string> = {
  locality: "Area",
  neighbourhood: "Neighbourhood",
  macrohood: "District",
  station: "Station",
  train_station: "Station",
  bus_stop: "Bus stop",
  aerodrome: "Airport",
  highway: "Street",
  major_road: "Street",
  medium_road: "Street",
  minor_road: "Street",
  path: "Path",
  park: "Park",
  hospital: "Hospital",
  museum: "Museum",
  school: "School",
  university: "University",
};
const label = (kind: string) =>
  KIND_LABEL[kind] ||
  (kind ? kind[0].toUpperCase() + kind.slice(1).replace(/_/g, " ") : "Place");

function distanceKm(a: Coord, b: Coord) {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/**
 * V6-OFF-01: folded names, computed once per loaded index rather than on every query.
 * Folding (NFKD + regex) dominated the scan: on a 109,993-entry London index it is most
 * of a ~50-75 ms query in Node, and Hermes is slower still. Keyed by the entries array,
 * so a replaced index gets its own cache and a dropped one is collected with it.
 */
const foldCache = new WeakMap<readonly OfflineIndexEntry[], string[]>();
function foldedNames(entries: readonly OfflineIndexEntry[]) {
  let names = foldCache.get(entries);
  if (!names || names.length !== entries.length) {
    names = entries.map((e) => fold(e[0]));
    foldCache.set(entries, names);
  }
  return names;
}

/** Ids of results from an offline pack start with this; see searchOfflineIndex. */
export const OFFLINE_PLACE_ID_PREFIX = "offline-";
/** True for a place that came from an on-device pack, not from a provider. */
export const isOfflinePlace = (p: Pick<Place, "id">) =>
  p.id.startsWith(OFFLINE_PLACE_ID_PREFIX);

/**
 * V6-OFF-01: whether Search should answer from the on-device index instead of the
 * provider. Only with an index loaded, and then when the network or provider cannot
 * answer (simulated offline, server unreachable, no provider configured) or the user
 * asked to prefer offline maps. When this is true the app makes no provider request.
 */
export function offlineSearchFirst(s: {
  indexReady: boolean;
  online: boolean;
  preferOffline: boolean;
  serverUnreachable: boolean;
  providerConfigured: boolean;
}) {
  if (!s.indexReady) return false;
  return (
    !s.online || s.preferOffline || s.serverUnreachable || !s.providerConfigured
  );
}

/**
 * Typing-time matches: places already on screen first, then offline index hits not
 * already listed (same name within ~50 m), up to `limit`.
 */
export function mergeLocalMatches(
  known: Place[],
  offline: Place[],
  limit = 8,
): Place[] {
  const out = known.slice(0, limit);
  for (const p of offline) {
    if (out.length >= limit) break;
    const dup = out.some(
      (k) =>
        fold(k.name) === fold(p.name) &&
        distanceKm(k.coordinate, p.coordinate) < 0.05,
    );
    if (!dup) out.push(p);
  }
  return out;
}

/**
 * Prefix/word search over the offline name index. Ranking: exact name, then name
 * prefix, then word prefix, then substring; ties broken by distance to `near`.
 * Returns no invented data: every hit is a named OSM feature from the pack.
 */
export function searchOfflineIndex(
  index: Pick<OfflineSearchIndex, "entries" | "region">,
  query: string,
  near?: Coord,
  limit = 8,
): Place[] {
  const q = fold(query);
  if (q.length < 2) return [];
  const names = foldedNames(index.entries);
  const scored: { e: OfflineIndexEntry; score: number }[] = [];
  for (let i = 0; i < names.length; i++) {
    const name = names[i];
    const e = index.entries[i];
    let score: number;
    if (name === q) score = 0;
    else if (name.startsWith(q)) score = 1;
    else if (name.includes(` ${q}`)) score = 2;
    else if (q.length >= 3 && name.includes(q)) score = 3;
    else continue;
    if (near) score += Math.min(distanceKm(near, [e[2], e[3]]), 60) / 61;
    scored.push({ e, score });
  }
  scored.sort((a, b) => a.score - b.score || a.e[0].length - b.e[0].length);
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const { e } of scored) {
    const key = `${fold(e[0])}|${label(e[1])}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: `${OFFLINE_PLACE_ID_PREFIX}${index.region}-${e[2].toFixed(5)},${e[3].toFixed(5)}`,
      name: e[0],
      subtitle: `${label(e[1])} · offline ${index.region} pack`,
      coordinate: [e[2], e[3]],
      category: e[1] || "place",
      source: `Offline pack · ${OFFLINE_ATTRIBUTION_TEXT}`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** PMTiles v3 files start with the ASCII magic "PMTiles" followed by version byte 3. */
export function isPmtilesV3(head: Uint8Array) {
  const magic = [0x50, 0x4d, 0x54, 0x69, 0x6c, 0x65, 0x73];
  return head.length >= 8 && magic.every((b, i) => head[i] === b) && head[7] === 3;
}

/**
 * Download URL for one pack file. The query carries the file's own hash, so a new pack
 * build gets a new URL and no cache can hand back a file from an older build (GEO-007).
 */
export function packFileUrl(
  base: string,
  region: string,
  file: OfflinePackFile,
  manifest: Pick<PackManifest, "files">,
) {
  const sha = manifest.files[file]?.sha256 ?? "";
  return `${base}/${region}/${file}${sha ? `?v=${sha.slice(0, 16)}` : ""}`;
}

/** Packs must list exactly the files the app downloads, each with a size and hash. */
export function manifestProblem(manifest: PackManifest): string | null {
  for (const name of OFFLINE_PACK_FILES)
    if (!manifest.files[name]) return `Pack manifest does not list ${name}.`;
  return null;
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * Incremental SHA-256 (FIPS 180-4) in plain JS, so the app can hash a 50+ MB pack in
 * chunks read from disk without holding it in memory or adding a native module.
 * Checked against node:crypto in tests/nexora-offline.test.ts.
 */
export class Sha256 {
  private h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private w = new Uint32Array(64);
  private buf = new Uint8Array(64);
  private used = 0;
  private total = 0;
  private done = false;

  private block(b: Uint8Array, o: number) {
    const w = this.w;
    for (let i = 0; i < 16; i++, o += 4)
      w[i] = (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    const h = this.h;
    let a = h[0], b2 = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (hh + S1 + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & b2) ^ (a & c) ^ (b2 & c))) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b2;
      b2 = a;
      a = (t1 + t2) | 0;
    }
    h[0] += a;
    h[1] += b2;
    h[2] += c;
    h[3] += d;
    h[4] += e;
    h[5] += f;
    h[6] += g;
    h[7] += hh;
  }

  update(data: Uint8Array) {
    if (this.done) throw new Error("Sha256 already finished.");
    let i = 0;
    this.total += data.length;
    if (this.used) {
      const take = Math.min(64 - this.used, data.length);
      this.buf.set(data.subarray(0, take), this.used);
      this.used += take;
      i = take;
      if (this.used < 64) return this;
      this.block(this.buf, 0);
      this.used = 0;
    }
    for (; i + 64 <= data.length; i += 64) this.block(data, i);
    if (i < data.length) {
      this.buf.set(data.subarray(i), 0);
      this.used = data.length - i;
    }
    return this;
  }

  hex() {
    if (!this.done) {
      const bits = this.total * 8;
      const pad = new Uint8Array(this.used < 56 ? 64 - this.used : 128 - this.used);
      pad[0] = 0x80;
      const v = new DataView(pad.buffer);
      v.setUint32(pad.length - 8, Math.floor(bits / 0x100000000));
      v.setUint32(pad.length - 4, bits >>> 0);
      const total = this.total;
      this.update(pad);
      this.total = total;
      this.done = true;
    }
    return Array.from(this.h, (x) => x.toString(16).padStart(8, "0")).join("");
  }
}

export function formatBytes(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

/**
 * Turns the online map document (downloaded with the pack) into a self-contained
 * offline page: inlines Leaflet, loads PMTiles + protomaps-leaflet, and installs
 * window.nexoraTileLayer so the page draws vector tiles read from the device file
 * through the React Native bridge instead of fetching raster tiles. Dark mode reuses
 * the page's existing CSS treatment of the tile pane.
 */
export function buildOfflineMapHtml(
  doc: string,
  assets: Record<(typeof OFFLINE_SHELL_ASSETS)[number], string>,
  opts: { maxZoom: number; bbox: [number, number, number, number] },
) {
  const safe = (js: string) => js.replace(/<\/script/gi, "<\\/script");
  const bridge = `<script>${safe(assets["pmtiles.js"])}</script><script>${safe(assets["protomaps-leaflet.js"])}</script><script>
(function(){
 var pending={},seq=0;
 function post(d){if(window.ReactNativeWebView)window.ReactNativeWebView.postMessage(JSON.stringify(d));}
 window.nexoraBytes=function(id,b64,err){var p=pending[id];if(!p)return;delete pending[id];if(err){p.reject(new Error(err));return;}var s=atob(b64),u=new Uint8Array(s.length);for(var i=0;i<s.length;i++)u[i]=s.charCodeAt(i);p.resolve({data:u.buffer});};
 var source={getKey:function(){return 'nexora-offline'},getBytes:function(offset,length){return new Promise(function(resolve,reject){var id=++seq;pending[id]={resolve:resolve,reject:reject};post({type:'bytes',id:id,offset:offset,length:length});});}};
 window.nexoraTileLayer=function(L){
  var b=${JSON.stringify(opts.bbox)};
  return protomapsL.leafletLayer({url:new pmtiles.PMTiles(source),flavor:'light',lang:'en',maxDataZoom:${opts.maxZoom},maxZoom:19,bounds:L.latLngBounds([b[1],b[0]],[b[3],b[2]]),attribution:${JSON.stringify(OFFLINE_ATTRIBUTION + " · offline pack")}});
 };
})();
</script>`;
  return doc
    .replace(
      /<link rel="stylesheet" href="\/api\/nexora\/map-assets\/leaflet\.css">/,
      () => `<style>${assets["leaflet.css"].replace(/<\/style/gi, "")}</style>`,
    )
    .replace(
      /<script src="\/api\/nexora\/map-assets\/leaflet\.js"><\/script>/,
      () => `<script>${safe(assets["leaflet.js"])}</script>${bridge}`,
    )
    .replace(
      "Map tiles are unavailable. Check your connection. Cached route is not offline navigation.",
      "Offline map pack could not be read. Re-download it in Settings.",
    );
}
