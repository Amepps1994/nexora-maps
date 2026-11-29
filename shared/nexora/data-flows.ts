/**
 * V6-PRIV-01 / V6-PRIV-02: the one factual source for what NEXORA sends where.
 *
 * The in-app privacy screen, the "What works today" provider rows and the public disclosure
 * (docs/PRIVACY_DATA_FLOWS.md, generated from this file by scripts/gen-privacy-disclosure.ts)
 * all read these entries, so they cannot drift apart. tests/nexora-data-flows.test.ts pins the
 * hosts below to the URLs the code really calls, and fails if the generated document is stale.
 *
 * Facts only. Legal identity, contact details, retention periods and third-party log
 * retention are owner decisions (OWNER_DECISIONS) and are never invented here.
 */

export type DataFlow = {
  id: string;
  /** What the user is doing when this happens. */
  feature: string;
  /** Who receives the data. */
  recipient: string;
  /** Hosts contacted (the code's defaults; the server may be configured to others). */
  hosts: readonly string[];
  /** device: the phone contacts the host itself. server: the phone asks the NEXORA API, which calls the host. */
  path: "device" | "server";
  /** What the recipient receives, in plain words. */
  sends: string;
  /** What it does not receive. */
  notSent: string;
  /** Operator site, where its own privacy policy and usage terms are published. */
  policy: string;
};

/** The NEXORA API itself (render.yaml, Render free plan). Every "server" flow passes through it. */
export const NEXORA_API_FLOW: DataFlow = {
  id: "nexora-api",
  feature: "Search, routes, nearby places, London disruptions, map pages and offline map downloads",
  recipient: "NEXORA API, hosted on Render",
  hosts: ["nexora-api-cfoh.onrender.com"],
  path: "device",
  sends:
    "Your device's IP address and the request itself: search text, the coordinates of every route point, or the point you browse nearby places around.",
  notSent:
    "No account, name, contact details or GPS history. NEXORA's own logs never record search text or coordinates; what Render's platform logs keep is an open owner decision.",
  policy: "https://render.com/privacy",
};

export const DATA_FLOWS: readonly DataFlow[] = [
  NEXORA_API_FLOW,
  {
    id: "map-vector",
    feature: "Viewing the online map (2D and 3D)",
    recipient: "OpenFreeMap",
    hosts: ["tiles.openfreemap.org"],
    path: "device",
    sends:
      "Your device's IP address and which map tiles you view, which reveals the area on screen.",
    notSent: "No GPS position, route or search text.",
    policy: "https://openfreemap.org",
  },
  {
    id: "map-raster",
    feature: "Viewing the map when the vector map cannot load (fallback only)",
    recipient: "OpenStreetMap Foundation tile servers",
    hosts: ["tile.openstreetmap.org"],
    path: "device",
    sends:
      "Your device's IP address and which map tiles you view, which reveals the area on screen. The NEXORA API's address is sent as the referrer, as the OpenStreetMap tile policy asks.",
    notSent: "No GPS position, route or search text. Offline maps never use these servers.",
    policy: "https://osmfoundation.org/wiki/Privacy_Policy",
  },
  {
    id: "search",
    feature: "Place and address search",
    recipient: "LocationIQ (Unwired Labs)",
    hosts: ["eu1.locationiq.com"],
    path: "server",
    sends: "The text you search for, with a fixed Greater London bias.",
    notSent: "Not your IP address or your position: the NEXORA API makes the call.",
    policy: "https://locationiq.com",
  },
  {
    id: "routing",
    feature: "Planning a route, and rerouting during live guidance",
    recipient: "FOSSGIS OSRM routing servers",
    hosts: ["routing.openstreetmap.de"],
    path: "server",
    sends:
      "The coordinates of the start, every intermediate stop and the destination, and the travel mode. When the start is \"My location\", or when live guidance reroutes, the start is your current GPS position. Cycling routes may also look up the nearest path to the start and destination.",
    notSent:
      "Not your IP address and not your GPS track, only the points of the route asked for. FOSSGIS says it keeps routing requests in its server logs.",
    policy: "https://routing.openstreetmap.de",
  },
  {
    id: "nearby",
    feature: "Nearby places",
    recipient: "Overpass API servers, then LocationIQ only when Overpass is unavailable",
    hosts: ["overpass-api.de", "overpass.private.coffee", "eu1.locationiq.com"],
    path: "server",
    sends:
      "A point rounded to a cache cell about 550 m across around where you browse, and the category you picked.",
    notSent: "Not your IP address and not your exact position.",
    policy: "https://overpass-api.de",
  },
  {
    id: "traffic",
    feature: "Live London disruptions layer",
    recipient: "Transport for London Unified API",
    hosts: ["api.tfl.gov.uk"],
    path: "server",
    sends: "A request for the London-wide disruption list.",
    notSent: "Nothing about you or your position.",
    policy: "https://tfl.gov.uk",
  },
];

/** What stays on the phone, and how it leaves (only by the user's own export). */
export const LOCAL_DATA = [
  "Saved places, Home and Work, preferences and demo reports are stored only on this device.",
  "Trip history is off by default. When on, it keeps completed trips on this device; no GPS trace is saved.",
  "Your live position is held in memory during a trip and is not stored or uploaded as a track.",
  "Offline map regions are stored on this device and searched there.",
  "Android cloud backup and device-to-device transfer exclude NEXORA's data. Use Export to move it.",
] as const;

/** Not decided yet. Shown as open items, never filled in with guesses. */
export const OWNER_DECISIONS = [
  "Data controller name and postal address",
  "Privacy contact (email or form) and support channel",
  "Retention periods for any server-side logs, including Render platform logs",
  "Lawful basis wording and DPIA sign-off",
  "Whether the guidance card may show turn text on a locked screen (unchanged for now)",
] as const;

/** Short lines for the in-app privacy screen, one per outside recipient. */
export function privacyScreenLines(): string[] {
  return [
    "Map tiles come straight from OpenFreeMap (or OpenStreetMap's servers as a fallback), so they see your IP address and the area you view.",
    "Search text goes to LocationIQ through the NEXORA server.",
    "Routes send the start, every stop and the destination to the FOSSGIS OSRM servers through the NEXORA server. With \"My location\" or a reroute, the start is your current position.",
    "Nearby places send a rounded point (about 550 m) to Overpass, or LocationIQ as a fallback.",
    "The NEXORA server sees your IP address and these requests but stores no GPS history.",
  ];
}

/** Provider rows for the "What works today" screen. */
export const PROVIDER_ROWS = {
  map: "OpenFreeMap vector tiles (OpenStreetMap data) · OpenStreetMap raster fallback · online",
  routing: "FOSSGIS OSRM test servers · up to 3 stops · no SLA or live traffic",
  nearby: "OpenStreetMap via Overpass · LocationIQ fallback · no business hours or reviews",
} as const;

/** Settings row for the current map style. */
export function mapStyleLine(view: "2d" | "3d"): string {
  return view === "3d"
    ? "Available · OpenFreeMap vector tiles with OpenStreetMap buildings"
    : "Available · OpenFreeMap vector tiles, flat · OpenStreetMap raster if it cannot load";
}

/** The public disclosure, rendered as Markdown. */
export function renderDisclosureMarkdown(): string {
  const out: string[] = [
    "# NEXORA Maps: what data goes where",
    "",
    "<!-- Generated from shared/nexora/data-flows.ts by `npx tsx scripts/gen-privacy-disclosure.ts`. Do not edit by hand. -->",
    "",
    "This is the factual data-flow statement behind the in-app privacy screen. It is not a",
    "finished privacy policy: the owner decisions at the end are still open.",
    "",
    "## Outside services",
    "",
    "| Feature | Recipient | Contacted by | What it receives | What it does not receive |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const f of DATA_FLOWS) {
    const via = f.path === "device" ? "Your device" : "NEXORA API";
    out.push(
      `| ${f.feature} | ${f.recipient} (${f.hosts.map((h) => `\`${h}\``).join(", ")}) | ${via} | ${f.sends} | ${f.notSent} |`,
    );
  }
  out.push("", "Each operator publishes its own privacy policy and usage terms:", "");
  for (const f of DATA_FLOWS) out.push(`- ${f.recipient}: ${f.policy}`);
  out.push("", "## On this device", "");
  for (const l of LOCAL_DATA) out.push(`- ${l}`);
  out.push("", "## Open owner decisions", "");
  for (const d of OWNER_DECISIONS) out.push(`- [ ] ${d}: _to be decided by the owner_`);
  out.push("");
  return out.join("\n");
}

/** One flow by id, for tests that pin hosts to the calling code. */
export function dataFlow(id: string): DataFlow {
  const f = DATA_FLOWS.find((x) => x.id === id);
  if (!f) throw new Error(`Unknown data flow ${id}`);
  return f;
}
