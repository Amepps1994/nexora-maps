/**
 * Live nearby places: Overpass query building, element mapping, and the
 * /api/nexora/places route (cache, validation, mirror fallback, failures).
 * Overpass is mocked; nothing leaves the test process.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createApp } from "../server/_core/app";
import {
  overpassUrls,
  DEFAULT_OVERPASS_URLS,
  buildNearbyRequest,
  placesFallbackDailyBudget,
  resolvePlacesFallback,
  type PlacesOptions,
} from "../server/nexora/places";
import {
  CHIP_CATEGORIES,
  PLACE_CATEGORIES,
  formatDistance,
  isPlaceCategory,
  mapLocationIqNearby,
  mapOverpassElements,
  nearbyCell,
  nearestPlaces,
  overpassQuery,
  dedupeEntries,
  upstreamRadiusM,
  NEARBY_CELL_MAX_OFFSET_M,
  NEARBY_CELL_DEG,
  NEARBY_INNER_RING_M,
  OVERPASS_INNER_LIMIT,
  type NearbyEntry,
} from "../shared/nexora/places";
import { haversineM } from "../shared/nexora/domain";
import { DailyBudget, sharedProviderBudget } from "../server/nexora/geocoder";

// Shape of a real Overpass `out center tags` reply (trimmed).
const overpassReply = {
  version: 0.6,
  generator: "Overpass API",
  elements: [
    {
      type: "way",
      id: 4256245,
      center: { lat: 51.5076, lon: -0.0994 },
      tags: {
        name: "Tate Modern",
        tourism: "museum",
        "addr:street": "Bankside",
      },
    },
    {
      type: "node",
      id: 111,
      lat: 51.5194,
      lon: -0.127,
      tags: { name: "British Museum", tourism: "museum" },
    },
    // Duplicate feature for the same place (node + building): kept once.
    {
      type: "node",
      id: 112,
      lat: 51.51941,
      lon: -0.12701,
      tags: { name: "British Museum", tourism: "museum" },
    },
    // No name, no coordinates, junk: all dropped.
    {
      type: "node",
      id: 113,
      lat: 51.5,
      lon: -0.1,
      tags: { tourism: "museum" },
    },
    { type: "way", id: 114, tags: { name: "Nowhere", tourism: "gallery" } },
    { type: "bogus" },
    {
      type: "node",
      id: 115,
      lat: 51.5081,
      lon: -0.0759,
      tags: { name: "Tower Bridge", amenity: "theatre" },
    },
  ],
};

describe("shared places helpers", () => {
  it("knows its categories and chips", () => {
    expect(isPlaceCategory("culture")).toBe(true);
    expect(isPlaceCategory("toString")).toBe(false);
    expect(isPlaceCategory(undefined)).toBe(false);
    for (const c of CHIP_CATEGORIES)
      expect(PLACE_CATEGORIES[c].filters.length).toBeGreaterThan(0);
  });

  it("builds a bounded Overpass query around the point", () => {
    const q = overpassQuery("parks", [-0.1, 51.5]);
    expect(q).toMatch(/^\[out:json\]\[timeout:\d+\];/);
    // V4-POI-04: category radius + the farthest a caller can sit from the cell centre.
    expect(q).toContain(
      'nwr["leisure"~"^(park|garden|nature_reserve)$"]["name"](around:3400,51.5,-0.1);',
    );
    // An inner ring with its own cap comes first, so a capped outer set cannot drop the nearest.
    expect(q).toContain(
      `["name"](around:${NEARBY_INNER_RING_M},51.5,-0.1););out center tags ${OVERPASS_INNER_LIMIT};`,
    );
    expect(q).toMatch(/out center tags 300;$/);
  });

  it("snaps points to ~500 m cells", () => {
    expect(nearbyCell([-0.1238, 51.5308])).toEqual([-0.125, 51.53]);
    expect(nearbyCell([-0.1236, 51.5309])).toEqual(
      nearbyCell([-0.1238, 51.5308]),
    );
  });

  it("maps elements to named, de-duplicated places", () => {
    const entries = mapOverpassElements("culture", overpassReply);
    expect(entries.map((e) => e.name)).toEqual([
      "Tate Modern",
      "British Museum",
      "Tower Bridge",
    ]);
    expect(entries[0]).toMatchObject({
      id: "osm-way-4256245",
      coordinate: [-0.0994, 51.5076],
      category: "Culture",
      kind: "Museum",
      area: "Bankside",
      source: "© OpenStreetMap contributors",
    });
    expect(entries[2].kind).toBe("Theatre");
    expect(() => mapOverpassElements("culture", { nope: 1 })).toThrow(
      TypeError,
    );
  });

  it("sorts by distance and writes a readable subtitle", () => {
    const entries = mapOverpassElements("culture", overpassReply);
    const near = nearestPlaces(entries, [-0.1269, 51.5194], 2);
    expect(near.map((p) => p.name)).toEqual(["British Museum", "Tate Modern"]);
    expect(near[0].subtitle).toBe("Museum · 10 m");
    expect(near[1].subtitle).toMatch(/^Museum · Bankside · 2\.\d km$/);
    expect(formatDistance(1234)).toBe("1.2 km");
    expect(formatDistance(12_345)).toBe("12 km");
  });

  it("reads Overpass endpoints from the environment", () => {
    expect(overpassUrls({})).toEqual(DEFAULT_OVERPASS_URLS);
    expect(overpassUrls({ NEXORA_OVERPASS_URL: "off" })).toEqual([]);
    expect(
      overpassUrls({
        NEXORA_OVERPASS_URL: "https://a/x, ftp://b, https://c/y",
      }),
    ).toEqual(["https://a/x", "https://c/y"]);
  });
});

// Shape of a LocationIQ Nearby reply (trimmed): lat/lon are strings.
const locationIqReply = [
  {
    place_id: "331",
    osm_type: "way",
    osm_id: "4256245",
    lat: "51.5076",
    lon: "-0.0994",
    class: "tourism",
    type: "museum",
    name: "Tate Modern",
    display_name: "Tate Modern, Bankside, London",
    address: { name: "Tate Modern", road: "Bankside", city: "London" },
    distance: 12,
  },
  {
    place_id: "332",
    osm_type: "node",
    osm_id: "111",
    lat: "51.5194",
    lon: "-0.127",
    class: "tourism",
    type: "museum",
    name: "",
    display_name: "British Museum, Great Russell Street, London",
    address: { suburb: "Bloomsbury" },
  },
  { place_id: "333", lat: "x", lon: "y", name: "Broken" },
  { place_id: "334", lat: "51.5", lon: "-0.1" }, // no name at all
];

const LIQ_ENV = {
  NEXORA_GEOCODER_PROVIDER: "locationiq",
  NEXORA_GEOCODER_KEY: "pk.test-key",
};

describe("LocationIQ Nearby fallback helpers", () => {
  it("is configured only with a LocationIQ key, and can be switched off", () => {
    expect(resolvePlacesFallback({})).toBeNull();
    expect(
      resolvePlacesFallback({ ...LIQ_ENV, NEXORA_PLACES_FALLBACK: "off" }),
    ).toBeNull();
    expect(
      resolvePlacesFallback({
        NEXORA_GEOCODER_URL: "https://geo.example/search",
        NEXORA_GEOCODER_KEY: "k",
      }),
    ).toBeNull();
    const fb = resolvePlacesFallback(LIQ_ENV)!;
    expect(fb.base.toString()).toBe("https://eu1.locationiq.com/v1/nearby");
    expect(fb.attribution).toMatch(/LocationIQ/);
  });

  it("builds a bounded nearby request for the category", () => {
    const url = new URL(
      buildNearbyRequest(resolvePlacesFallback(LIQ_ENV)!, "food", [
        -0.13, 51.505,
      ]),
    );
    expect(url.searchParams.get("tag")).toBe(
      "amenity:restaurant,amenity:cafe,amenity:fast_food,amenity:pub",
    );
    expect(url.searchParams.get("radius")).toBe("1600"); // 1,200 m + cell offset
    expect(url.searchParams.get("limit")).toBe("50");
    expect(url.searchParams.get("lat")).toBe("51.505");
    expect(url.searchParams.get("lon")).toBe("-0.13");
  });

  it("keeps a separate daily budget under the free plan", () => {
    expect(placesFallbackDailyBudget({})).toBe(800);
    expect(
      placesFallbackDailyBudget({ NEXORA_PLACES_FALLBACK_DAILY_BUDGET: "50" }),
    ).toBe(50);
    expect(
      placesFallbackDailyBudget({ NEXORA_PLACES_FALLBACK_DAILY_BUDGET: "-1" }),
    ).toBe(800);
  });

  it("maps nearby results like Overpass elements", () => {
    const entries = mapLocationIqNearby("culture", locationIqReply);
    expect(entries.map((e) => e.name)).toEqual([
      "Tate Modern",
      "British Museum",
    ]);
    expect(entries[0]).toMatchObject({
      id: "osm-way-4256245",
      coordinate: [-0.0994, 51.5076],
      category: "Culture",
      kind: "Museum",
      area: "Bankside",
    });
    expect(entries[1]).toMatchObject({
      id: "osm-node-111",
      area: "Bloomsbury",
    });
    expect(() => mapLocationIqNearby("culture", { error: "x" })).toThrow(
      TypeError,
    );
  });
});

/** A reply that never arrives: rejects only when the request is aborted. */
const hang = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(new DOMException("aborted", "AbortError")),
    );
  });

describe("/api/nexora/places", () => {
  const realFetch = globalThis.fetch;
  const servers: Server[] = [];
  let upstream: { url: string; body: string }[] = [];
  let reply: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response> = () =>
    new Response(JSON.stringify(overpassReply), { status: 200 });

  beforeAll(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (input: any, init?: any) => {
        const url = String(input instanceof Request ? input.url : input);
        if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
        upstream.push({ url, body: String(init?.body ?? "") });
        return reply(url, init);
      },
    );
  });
  afterEach(() => {
    upstream = [];
    reply = () => new Response(JSON.stringify(overpassReply), { status: 200 });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  });

  async function listen(places: PlacesOptions = {}) {
    const s = createApp({
      places: { spacingMs: 0, fallbackSpacingMs: 0, env: {}, ...places },
    }).listen(0);
    await new Promise<void>((r) => s.once("listening", r));
    servers.push(s);
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    return (path: string, init?: RequestInit) => realFetch(`${base}${path}`, init);
  }

  it("returns live places, closest first, and caches the cell", async () => {
    const call = await listen();
    const r = await call(
      "/api/nexora/places?category=culture&lat=51.5194&lon=-0.1269",
    );
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.attribution).toBe("© OpenStreetMap contributors");
    expect(body.places[0].name).toBe("British Museum");
    expect(upstream).toHaveLength(1);
    expect(upstream[0].url).toBe(DEFAULT_OVERPASS_URLS[0]);
    expect(decodeURIComponent(upstream[0].body)).toContain(
      '["tourism"~"^(museum|gallery|attraction)$"]',
    );
    // Same ~500 m cell: answered from cache, distances from the new point.
    const again = await (
      await call("/api/nexora/places?category=culture&lat=51.5195&lon=-0.1268")
    ).json();
    expect(again.places[0].name).toBe("British Museum");
    expect(upstream).toHaveLength(1);
  });

  it("rejects bad input without calling Overpass", async () => {
    const call = await listen();
    for (const q of [
      "category=casinos&lat=51.5&lon=-0.1",
      "category=culture&lat=91&lon=0",
      "category=culture&lat=abc&lon=0",
      "category=culture",
    ]) {
      const r = await call(`/api/nexora/places?${q}`);
      expect(r.status).toBe(400);
    }
    expect(upstream).toHaveLength(0);
  });

  it("falls back to the mirror when the main instance fails", async () => {
    const call = await listen();
    reply = (url) =>
      url === DEFAULT_OVERPASS_URLS[0]
        ? new Response("busy", { status: 504 })
        : new Response(JSON.stringify(overpassReply), { status: 200 });
    const r = await call("/api/nexora/places?category=parks&lat=51.5&lon=-0.1");
    expect(r.status).toBe(200);
    expect(upstream.map((u) => u.url)).toEqual(DEFAULT_OVERPASS_URLS);
  });

  it("answers 503 with a friendly error when every instance fails", async () => {
    const call = await listen();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reply = () => new Response("rate limited", { status: 429 });
    const r = await call("/api/nexora/places?category=food&lat=51.5&lon=-0.1");
    expect(r.status).toBe(503);
    expect((await r.json()).error).toMatch(/busy/);
    const line = JSON.parse(String(warn.mock.calls.at(-1)?.[0]));
    expect(line).toMatchObject({
      event: "provider_failure",
      provider: "places",
      class: "rate_limited",
    });
    expect(JSON.stringify(line)).not.toContain("51.5");
    warn.mockRestore();
  });

  it("answers 502 on a malformed reply", async () => {
    const call = await listen();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reply = () => new Response(JSON.stringify({ nope: true }), { status: 200 });
    const r = await call(
      "/api/nexora/places?category=stations&lat=51.5&lon=-0.1",
    );
    expect(r.status).toBe(502);
    warn.mockRestore();
  });

  it("gives up on a hanging instance after its own time slot", async () => {
    const call = await listen({ attemptMs: 150, budgetMs: 2000 });
    reply = (url, init) =>
      url === DEFAULT_OVERPASS_URLS[0]
        ? hang(init)
        : new Response(JSON.stringify(overpassReply), { status: 200 });
    const started = Date.now();
    const r = await call("/api/nexora/places?category=culture&lat=51.5&lon=-0.1");
    expect(r.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(upstream.map((u) => u.url)).toEqual(DEFAULT_OVERPASS_URLS);
  });

  it("answers from LocationIQ Nearby when Overpass is down", async () => {
    const call = await listen({ env: LIQ_ENV, attemptMs: 100, budgetMs: 3000 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reply = (url, init) =>
      url.includes("locationiq.com")
        ? new Response(JSON.stringify(locationIqReply), { status: 200 })
        : url === DEFAULT_OVERPASS_URLS[0]
          ? new Response("bad gateway", { status: 502 })
          : hang(init);
    const r = await call(
      "/api/nexora/places?category=culture&lat=51.5194&lon=-0.1269",
    );
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.attribution).toMatch(/LocationIQ/);
    expect(body.places[0].name).toBe("British Museum");
    const liq = upstream.find((u) => u.url.includes("locationiq.com"))!;
    expect(new URL(liq.url).pathname).toBe("/v1/nearby");
    // The fallback is logged without the key or the caller's position.
    const logged = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("provider_fallback");
    expect(logged).not.toContain("pk.test-key");
    expect(logged).not.toContain("51.5");
    // Cached with its own attribution.
    const again = await (
      await call("/api/nexora/places?category=culture&lat=51.5195&lon=-0.1268")
    ).json();
    expect(again.attribution).toMatch(/LocationIQ/);
    expect(
      upstream.filter((u) => u.url.includes("locationiq.com")),
    ).toHaveLength(1);
    warn.mockRestore();
  });

  it("treats LocationIQ's 404 as nothing nearby", async () => {
    const call = await listen({ env: LIQ_ENV });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reply = (url) =>
      url.includes("locationiq.com")
        ? new Response(JSON.stringify({ error: "No results" }), { status: 404 })
        : new Response("down", { status: 503 });
    const r = await call("/api/nexora/places?category=parking&lat=51.5&lon=-0.1");
    expect(r.status).toBe(200);
    expect((await r.json()).places).toEqual([]);
    warn.mockRestore();
  });

  it("stops using the fallback when its daily budget is spent", async () => {
    const call = await listen({
      env: { ...LIQ_ENV, NEXORA_PLACES_FALLBACK_DAILY_BUDGET: "1" },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reply = (url) =>
      url.includes("locationiq.com")
        ? new Response(JSON.stringify(locationIqReply), { status: 200 })
        : new Response("down", { status: 503 });
    expect(
      (await call("/api/nexora/places?category=food&lat=51.5&lon=-0.1")).status,
    ).toBe(200);
    const r = await call("/api/nexora/places?category=parks&lat=51.5&lon=-0.1");
    expect(r.status).toBe(503);
    expect(
      upstream.filter((u) => u.url.includes("locationiq.com")),
    ).toHaveLength(1);
    warn.mockRestore();
  });
});

// ---- WS-G (V4 audit): radius, dedup, limits, single-flight, shared quota --------------------

const M_PER_DEG_LAT = 111_320;
const node = (id: number, lon: number, lat: number, name: string, tags = {}) => ({
  type: "node",
  id,
  lat,
  lon,
  tags: { name, amenity: "cafe", ...tags },
});

describe("radius from the caller (V4-POI-04)", () => {
  it("covers the whole radius of anyone in the cell", () => {
    // Worst case is a cell corner on the equator: half a cell in each axis.
    const corner = haversineM([0, 0], [NEARBY_CELL_DEG / 2, NEARBY_CELL_DEG / 2]);
    expect(corner).toBeLessThanOrEqual(NEARBY_CELL_MAX_OFFSET_M);
    expect(upstreamRadiusM("food")).toBe(PLACE_CATEGORIES.food.radiusM + NEARBY_CELL_MAX_OFFSET_M);
  });

  it("keeps a place on the far side of the caller and drops one beyond the radius", () => {
    const user: [number, number] = [-0.0976, 51.5024]; // near the NE corner of cell [-0.1, 51.5]
    const cell = nearbyCell(user);
    expect(cell).toEqual([-0.1, 51.5]);
    const far: [number, number] = [user[0], user[1] + 1150 / M_PER_DEG_LAT]; // 1,150 m north
    const beyond: [number, number] = [user[0], user[1] - 1250 / M_PER_DEG_LAT]; // 1,250 m south
    // The far-side place is inside what the cell asks upstream for...
    expect(haversineM(cell, far)).toBeGreaterThan(PLACE_CATEGORIES.food.radiusM);
    expect(haversineM(cell, far)).toBeLessThan(upstreamRadiusM("food"));
    const entries = mapOverpassElements("food", {
      elements: [node(1, ...far, "Far Café"), node(2, ...beyond, "Beyond Café")],
    });
    // ...and the reply keeps only places within 1,200 m of the caller.
    const near = nearestPlaces(entries, user, 25, PLACE_CATEGORIES.food.radiusM);
    expect(near.map((p) => p.name)).toEqual(["Far Café"]);
  });
});

describe("de-duplication (V4-POI-02)", () => {
  const entry = (id: string, name: string, at: [number, number]): NearbyEntry => ({
    id,
    name,
    coordinate: at,
    category: "Food",
    kind: "Café",
    source: "© OpenStreetMap contributors",
  });

  it("keeps two branches with the same name 400 m apart", () => {
    const entries = mapOverpassElements("food", {
      elements: [
        node(1, -0.1, 51.5, "Costa Coffee"),
        node(2, -0.1, 51.5 + 400 / M_PER_DEG_LAT, "Costa Coffee"),
      ],
    });
    expect(entries.map((e) => e.id)).toEqual(["osm-node-1", "osm-node-2"]);
  });

  it("merges a station node and its area way, and an element repeated by the inner ring", () => {
    const entries = mapOverpassElements("stations", {
      elements: [
        node(10, -0.1233, 51.5309, "King's Cross", { railway: "station" }),
        {
          type: "way",
          id: 20,
          center: { lat: 51.5318, lon: -0.1240 }, // ~110 m from the node
          tags: { name: "King's Cross", railway: "station" },
        },
        node(10, -0.1233, 51.5309, "King's Cross", { railway: "station" }),
        node(30, -0.1260, 51.5300, "St Pancras", { railway: "station" }),
      ],
    });
    expect(entries.map((e) => e.id)).toEqual(["osm-node-10", "osm-node-30"]);
  });

  it("uses the same rule for LocationIQ results", () => {
    const row = (id: string, lat: number) => ({
      place_id: id,
      osm_type: "node",
      osm_id: id,
      lat: String(lat),
      lon: "-0.1",
      type: "cafe",
      name: "Pret A Manger",
    });
    const entries = mapLocationIqNearby("food", [
      row("1", 51.5),
      row("1", 51.5),
      row("2", 51.5 + 30 / M_PER_DEG_LAT), // 30 m away: same place mapped twice
      row("3", 51.5 + 400 / M_PER_DEG_LAT),
    ]);
    expect(entries.map((e) => e.id)).toEqual(["osm-node-1", "osm-node-3"]);
    expect(dedupeEntries("food", [entry("a", "X", [0, 0]), entry("a", "Y", [1, 1])])).toHaveLength(1);
  });
});

describe("shared daily budget (V4-POI-03)", () => {
  it("reserves, commits and refunds", () => {
    const b = new DailyBudget(2, () => Date.UTC(2026, 10, 28, 12));
    const a = b.reserve()!;
    const c = b.reserve()!;
    expect(b.reserve()).toBeNull();
    c.refund();
    c.refund(); // settling twice changes nothing
    a.commit();
    a.refund(); // already committed
    expect(b.snapshot()).toMatchObject({ usedToday: 1, remaining: 1 });
    expect(b.take()).toBe(true);
    expect(b.take()).toBe(false);
  });

  it("gives each route a lane of one budget per key", () => {
    const app = {};
    const search = sharedProviderBudget(app, "pk.k", "search", 3);
    const places = sharedProviderBudget(app, "pk.k", "places", 1);
    expect(sharedProviderBudget(app, "pk.k", "places", 1)).toBe(places);
    expect(search.parent).toBe(places.parent);
    expect(search.parent!.limit).toBe(4);
    expect(places.take()).toBe(true);
    expect(places.take()).toBe(false); // its own sub-limit
    expect(search.take()).toBe(true); // search still has its lane
    expect(search.parent!.snapshot().usedToday).toBe(2);
    // The provider saying the day is gone stops every lane on that key.
    places.markExhausted();
    expect(search.available()).toBe(false);
    // Another key, or another server, is separate.
    expect(sharedProviderBudget(app, "pk.other", "search", 3).available()).toBe(true);
    expect(sharedProviderBudget({}, "pk.k", "search", 3).available()).toBe(true);
    // "off" on any lane leaves the total unlimited.
    const open = {};
    sharedProviderBudget(open, "k", "search", null);
    expect(sharedProviderBudget(open, "k", "places", 5).parent!.limit).toBeNull();
  });
});

describe("/api/nexora/places limits and single-flight", () => {
  const realFetch = globalThis.fetch;
  const servers: Server[] = [];
  let upstream: string[] = [];
  let reply: (url: string, init?: RequestInit) => Response | Promise<Response>;
  const ok = (body: unknown = overpassReply) =>
    new Response(JSON.stringify(body), { status: 200 });

  beforeAll(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input: any, init?: any) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
      upstream.push(url);
      return reply(url, init);
    });
  });
  afterEach(() => {
    upstream = [];
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  });

  async function listen(places: PlacesOptions = {}) {
    const s = createApp({
      routes: { geocoderSpacingMs: 0 },
      places: { spacingMs: 0, fallbackSpacingMs: 0, env: {}, ...places },
    }).listen(0);
    await new Promise<void>((r) => s.once("listening", r));
    servers.push(s);
    const base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    return (path: string, ip = "203.0.113.1", signal?: AbortSignal) =>
      realFetch(`${base}${path}`, { headers: { "X-Forwarded-For": ip }, signal });
  }
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  };

  it("counts cached requests toward the per-client limit (V4-POI-01)", async () => {
    reply = () => ok();
    const call = await listen();
    const path = "/api/nexora/places?category=culture&lat=51.5194&lon=-0.1269";
    // Normal browsing: highlights plus six chips is well under the limit.
    for (const c of ["highlights", ...CHIP_CATEGORIES])
      expect((await call(`/api/nexora/places?category=${c}&lat=51.5&lon=-0.1`)).status).toBe(200);
    for (let i = 0; i < 30 - 7; i++) expect((await call(path)).status).toBe(200);
    const limited = await call(path);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
    // Another client is still served (from the cache: no new upstream call).
    const before = upstream.length;
    expect((await call(path, "203.0.113.2")).status).toBe(200);
    expect(upstream.length).toBe(before);
  });

  it("sends one upstream call for ten parallel requests in a cell", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    reply = async () => {
      await gate;
      return ok();
    };
    const call = await listen();
    const pending = Array.from({ length: 10 }, (_, i) =>
      call(`/api/nexora/places?category=culture&lat=51.519${i}&lon=-0.1269`, `198.51.100.${i}`),
    );
    await until(() => upstream.length > 0);
    await new Promise((r) => setTimeout(r, 100));
    release();
    const replies = await Promise.all(pending);
    expect(replies.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(upstream).toHaveLength(1);
  });

  it("keeps the shared call going when one waiting client leaves", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    reply = async (_url, init) => {
      await gate;
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return ok();
    };
    const call = await listen();
    const gone = new AbortController();
    const first = call("/api/nexora/places?category=parks&lat=51.5&lon=-0.1", "1.1.1.1", gone.signal)
      .catch(() => null);
    await until(() => upstream.length > 0);
    const second = call("/api/nexora/places?category=parks&lat=51.5001&lon=-0.1", "1.1.1.2");
    await new Promise((r) => setTimeout(r, 50));
    gone.abort();
    await first;
    await new Promise((r) => setTimeout(r, 50));
    release();
    expect((await second).status).toBe(200);
    expect(upstream).toHaveLength(1);
  });

  it("returns the nearest place even when it is last of more than 300", async () => {
    const elements = Array.from({ length: 350 }, (_, i) =>
      node(1000 + i, -0.1 + (i % 50) * 0.0002, 51.506 + Math.floor(i / 50) * 0.0002, `Café ${i}`),
    );
    elements.push(node(9999, -0.1, 51.5001, "Corner Café"));
    reply = () => ok({ elements });
    const call = await listen();
    const body = await (await call("/api/nexora/places?category=food&lat=51.5&lon=-0.1")).json();
    expect(body.places[0].name).toBe("Corner Café");
    expect(body.places).toHaveLength(25);
  });

  it("does not spend fallback quota on a request that left while queued", async () => {
    const env = {
      ...LIQ_ENV,
      NEXORA_OVERPASS_URL: "off",
      NEXORA_PLACES_FALLBACK_DAILY_BUDGET: "2",
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reply = (_url, init) => hang(init);
    const call = await listen({ env, budgetMs: 5000 });
    const a = new AbortController();
    const b = new AbortController();
    const first = call("/api/nexora/places?category=food&lat=51.5&lon=-0.1", "2.2.2.1", a.signal)
      .catch(() => null);
    await until(() => upstream.length > 0);
    const second = call("/api/nexora/places?category=food&lat=51.6&lon=-0.1", "2.2.2.2", b.signal)
      .catch(() => null);
    await new Promise((r) => setTimeout(r, 50));
    b.abort(); // left while waiting behind the first: never reaches LocationIQ
    await second;
    await new Promise((r) => setTimeout(r, 100)); // let the server see it go
    a.abort(); // reached LocationIQ: counted
    await first;
    await new Promise((r) => setTimeout(r, 50));
    expect(upstream).toHaveLength(1);
    reply = () => ok(locationIqReply);
    // One call is left of the two, so this one is served and the next is refused.
    expect((await call("/api/nexora/places?category=food&lat=51.7&lon=-0.1", "2.2.2.3")).status).toBe(200);
    expect((await call("/api/nexora/places?category=food&lat=51.8&lon=-0.1", "2.2.2.4")).status).toBe(503);
    expect(upstream).toHaveLength(2);
    warn.mockRestore();
  });

  it("stops address search too when LocationIQ says the key's day is spent", async () => {
    vi.stubEnv("NEXORA_GEOCODER_PROVIDER", "locationiq");
    vi.stubEnv("NEXORA_GEOCODER_KEY", LIQ_ENV.NEXORA_GEOCODER_KEY);
    vi.stubEnv("NEXORA_GEOCODER_URL", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    reply = (url) =>
      url.includes("locationiq.com")
        ? new Response(JSON.stringify({ error: "Rate Limited Day" }), { status: 429 })
        : new Response("down", { status: 503 });
    const call = await listen({ env: LIQ_ENV });
    expect((await call("/api/nexora/places?category=food&lat=51.5&lon=-0.1")).status).toBe(503);
    const before = upstream.length;
    const search = await call("/api/nexora/search?q=tate%20modern");
    expect(search.status).toBe(503);
    expect((await search.json()).budgetExhausted).toBe(true);
    expect(upstream.length).toBe(before); // search never called LocationIQ
    warn.mockRestore();
  });
});
