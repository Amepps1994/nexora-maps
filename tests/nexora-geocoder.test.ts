import { describe, it, expect } from "vitest";
import {
  buildSearchRequest,
  DailyBudget,
  isEmptyResultStatus,
  LOCATIONIQ_DEFAULT_URL,
  resolveGeocoder,
  sharedProviderBudget,
} from "../server/nexora/geocoder";
import { geocoderSchema } from "../shared/nexora/provider";

describe("geocoder configuration", () => {
  it("is unconfigured by default", () =>
    expect(resolveGeocoder({})).toBeNull());
  it("refuses public Nominatim even when configured", () =>
    expect(
      resolveGeocoder({
        NEXORA_GEOCODER_URL: "https://nominatim.openstreetmap.org/search",
      }),
    ).toBeNull());
  it("refuses LocationIQ without an access token", () =>
    expect(resolveGeocoder({ NEXORA_GEOCODER_PROVIDER: "locationiq" })).toBeNull());
  it("refuses sending a key over plain HTTP", () =>
    expect(
      resolveGeocoder({
        NEXORA_GEOCODER_URL: "http://geo.example/search",
        NEXORA_GEOCODER_KEY: "k",
      }),
    ).toBeNull());
  it("defaults LocationIQ to the EU endpoint with attribution", () => {
    const g = resolveGeocoder({
      NEXORA_GEOCODER_PROVIDER: "locationiq",
      NEXORA_GEOCODER_KEY: "pk.test",
    });
    expect(g?.provider).toBe("locationiq");
    expect(g?.base.toString()).toBe(LOCATIONIQ_DEFAULT_URL);
    expect(g?.attribution).toContain("Search by LocationIQ.com");
  });
  it("detects LocationIQ from its hostname", () =>
    expect(
      resolveGeocoder({
        NEXORA_GEOCODER_URL: "https://us1.locationiq.com/v1/search",
        NEXORA_GEOCODER_KEY: "pk.test",
      })?.provider,
    ).toBe("locationiq"));
});

describe("geocoder requests", () => {
  it("sends the LocationIQ key as a query parameter, GB only", () => {
    const g = resolveGeocoder({
      NEXORA_GEOCODER_PROVIDER: "locationiq",
      NEXORA_GEOCODER_KEY: "pk.test",
    })!;
    const { url, headers } = buildSearchRequest(g, "SE1 9TG");
    const u = new URL(url);
    expect(u.searchParams.get("key")).toBe("pk.test");
    expect(u.searchParams.get("q")).toBe("SE1 9TG");
    expect(u.searchParams.get("countrycodes")).toBe("gb");
    expect(u.searchParams.get("format")).toBe("json");
    expect(headers.Authorization).toBeUndefined();
  });
  it("sends a generic Nominatim-compatible key as a Bearer header", () => {
    const g = resolveGeocoder({
      NEXORA_GEOCODER_URL: "https://geo.example/search",
      NEXORA_GEOCODER_KEY: "secret",
    })!;
    const { url, headers } = buildSearchRequest(g, "Tate Modern");
    expect(new URL(url).searchParams.get("key")).toBeNull();
    expect(headers.Authorization).toBe("Bearer secret");
  });
  it("treats LocationIQ 404 as an empty result, not a failure", () => {
    const g = resolveGeocoder({
      NEXORA_GEOCODER_PROVIDER: "locationiq",
      NEXORA_GEOCODER_KEY: "pk.test",
    })!;
    expect(isEmptyResultStatus(g, 404)).toBe(true);
    expect(isEmptyResultStatus(g, 500)).toBe(false);
  });
  it("parses a LocationIQ-shaped response", () => {
    const parsed = geocoderSchema.parse([
      {
        place_id: "331887563",
        licence: "https://locationiq.com/attribution",
        osm_type: "way",
        osm_id: "41293467",
        lat: "51.5075953",
        lon: "-0.0993489",
        display_name: "Tate Modern, Bankside, London, SE1 9TG, United Kingdom",
        class: "tourism",
        type: "museum",
        importance: 0.6,
      },
    ]);
    expect(parsed[0].lat).toBeCloseTo(51.5076);
  });
});

/**
 * V5-POI-02: budgets are in memory on one Render instance. These pin down the behaviour the
 * render.yaml and geocoder.ts notes describe: UTC rollover, refunds across midnight, release of
 * calls that never left, and a restart starting from zero.
 */
describe("in-memory daily budget (V5-POI-02)", () => {
  const clock = (start: number) => {
    let t = start;
    return { now: () => t, set: (v: number) => (t = v) };
  };
  const NOON = Date.UTC(2026, 10, 28, 12);
  const BEFORE_MIDNIGHT = Date.UTC(2026, 10, 28, 23, 59, 59);
  const AFTER_MIDNIGHT = Date.UTC(2026, 10, 29, 0, 0, 1);

  it("rolls over at UTC midnight, not local midnight", () => {
    const c = clock(NOON);
    const b = new DailyBudget(2, c.now);
    expect(b.take()).toBe(true);
    expect(b.take()).toBe(true);
    expect(b.take()).toBe(false);
    c.set(BEFORE_MIDNIGHT);
    expect(b.available()).toBe(false);
    expect(b.snapshot().resetsAt).toBe("2026-11-29T00:00:00.000Z");
    c.set(AFTER_MIDNIGHT);
    expect(b.snapshot()).toMatchObject({ usedToday: 0, remaining: 2 });
    expect(b.take()).toBe(true);
  });

  it("clears a provider 'day is gone' at UTC midnight on every lane", () => {
    const c = clock(NOON);
    const app = {};
    const search = sharedProviderBudget(app, "pk.k", "search", 5, c.now);
    const places = sharedProviderBudget(app, "pk.k", "places", 5, c.now);
    search.markExhausted();
    expect(places.available()).toBe(false);
    c.set(AFTER_MIDNIGHT);
    expect(search.available()).toBe(true);
    expect(places.available()).toBe(true);
  });

  it("a refund after midnight does not give the new day an extra call", () => {
    const c = clock(BEFORE_MIDNIGHT);
    const app = {};
    const lane = sharedProviderBudget(app, "pk.k", "places", 1, c.now);
    const late = lane.reserve()!; // reserved yesterday, still queued
    c.set(AFTER_MIDNIGHT);
    expect(lane.take()).toBe(true); // today's only call
    late.refund(); // yesterday's never left: nothing to give back today
    expect(lane.take()).toBe(false);
    expect(lane.parent!.snapshot().usedToday).toBe(1);
  });

  it("releases a call cancelled before dispatch on the lane and the shared total", () => {
    const c = clock(NOON);
    const app = {};
    const search = sharedProviderBudget(app, "pk.k", "search", 1, c.now);
    const places = sharedProviderBudget(app, "pk.k", "places", 1, c.now);
    const queued = places.reserve()!;
    expect(places.reserve()).toBeNull();
    expect(search.parent!.snapshot().usedToday).toBe(1);
    queued.refund(); // aborted while waiting in the queue
    expect(search.parent!.snapshot().usedToday).toBe(0);
    expect(places.take()).toBe(true);
    expect(search.take()).toBe(true);
  });

  it("starts from zero after a restart (a new server process)", () => {
    const c = clock(NOON);
    const before = sharedProviderBudget({}, "pk.k", "search", 2, c.now);
    expect(before.take()).toBe(true);
    expect(before.take()).toBe(true);
    expect(before.available()).toBe(false);
    // A restart builds a new app; the counts are not carried over. Only LocationIQ's own
    // daily limit (its "Rate Limited Day" reply) still applies, which is why the defaults
    // in render.yaml are set low enough for a restart within the day.
    const after = sharedProviderBudget({}, "pk.k", "search", 2, c.now);
    expect(after.snapshot()).toMatchObject({ usedToday: 0, remaining: 2 });
  });
});
