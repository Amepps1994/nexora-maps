/**
 * GET /api/nexora/places?category=<id>&lat=<lat>&lon=<lon>
 *
 * Live nearby places from OpenStreetMap via the public Overpass API: free, no key, ODbL data.
 * Requests are snapped to ~500 m cells and cached (default 6 h) so a busy area costs one
 * upstream call (concurrent misses for one cell share a single call, V4-POI-03); every request,
 * cached or not, counts toward the per-client limit (V4-POI-01); calls go one at a time with a gap (Overpass fair use), with a mirror tried
 * when the main instance fails, and LocationIQ Nearby as a last resort when a key is set.
 * No query text, coordinates or key are logged.
 */
import type { Express } from "express";
import { z } from "zod";
import { serverUserAgent } from "./server-identity";
import { SearchCache, resolveGeocoder, sharedProviderBudget } from "./geocoder";
import { ProviderQueue, QueueFullError, RateLimiter } from "./routes";
import {
  LOCATIONIQ_NEARBY_TAGS,
  PLACES_ATTRIBUTION,
  PLACE_CATEGORIES,
  PLACE_CATEGORY_IDS,
  isPlaceCategory,
  mapLocationIqNearby,
  mapOverpassElements,
  nearbyCell,
  nearestPlaces,
  overpassQuery,
  upstreamRadiusM,
  type NearbyEntry,
  type PlaceCategory,
} from "../../shared/nexora/places";
import { asyncRoute } from "../_core/async-route";

type Env = Record<string, string | undefined>;

export const DEFAULT_OVERPASS_URLS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

/** NEXORA_OVERPASS_URL may list several endpoints separated by commas, tried in order. */
export function overpassUrls(env: Env = process.env): string[] {
  const raw = (env.NEXORA_OVERPASS_URL ?? "").trim();
  if (!raw) return DEFAULT_OVERPASS_URLS;
  if (raw === "off") return [];
  return raw
    .split(",")
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//.test(u));
}

export type PlacesOptions = {
  /** Gap between upstream calls (default 1000 ms). */
  spacingMs?: number;
  /** Cache lifetime (default 6 h). */
  cacheTtlMs?: number;
  /** Requests per client per minute (default 30). */
  perMinute?: number;
  /** Whole-request time budget (default 14 s; below the app's timeout). */
  budgetMs?: number;
  /** Most time one Overpass endpoint may take (default 5 s). */
  attemptMs?: number;
  /** Time kept back for the fallback when Overpass is slow (default 3.5 s). */
  fallbackReserveMs?: number;
  /** Gap between fallback calls (default 1000 ms). */
  fallbackSpacingMs?: number;
  now?: () => number;
  env?: Env;
};


/**
 * Overpass is a volunteer service and is sometimes overloaded for minutes at a time (502s and
 * hangs seen on 28 Nov 2026). When the server has a LocationIQ key (the address-search key),
 * its Nearby API, built on the same OpenStreetMap data, answers instead.
 * NEXORA_PLACES_FALLBACK=off disables it.
 */
export function resolvePlacesFallback(env: Env = process.env) {
  if ((env.NEXORA_PLACES_FALLBACK ?? "").trim().toLowerCase() === "off") return null;
  const g = resolveGeocoder(env);
  if (!g || g.provider !== "locationiq") return null;
  return {
    base: new URL("/v1/nearby", g.base.origin),
    key: g.key,
    attribution: g.attribution,
  };
}
export type PlacesFallback = NonNullable<ReturnType<typeof resolvePlacesFallback>>;

/**
 * NEXORA_PLACES_FALLBACK_DAILY_BUDGET: fallback calls per UTC day (default 800). It is a lane of
 * the one budget for the LocationIQ key that address search also spends (`sharedProviderBudget`):
 * 4,000 search + 800 places stays under LocationIQ's free 5,000 a day, and LocationIQ saying the
 * day is spent stops both.
 */
export const DEFAULT_PLACES_FALLBACK_DAILY_BUDGET = 800;
export function placesFallbackDailyBudget(env: Env = process.env): number {
  const n = Number((env.NEXORA_PLACES_FALLBACK_DAILY_BUDGET ?? "").trim());
  return Number.isFinite(n) && n > 0
    ? Math.floor(n)
    : DEFAULT_PLACES_FALLBACK_DAILY_BUDGET;
}

export function buildNearbyRequest(
  fb: PlacesFallback,
  category: PlaceCategory,
  at: [number, number],
): string {
  const url = new URL(fb.base.toString());
  url.searchParams.set("key", fb.key);
  url.searchParams.set("lat", String(at[1]));
  url.searchParams.set("lon", String(at[0]));
  url.searchParams.set("tag", LOCATIONIQ_NEARBY_TAGS[category]);
  // The cell centre plus the largest offset of a caller in it (V4-POI-04).
  url.searchParams.set("radius", String(upstreamRadiusM(category)));
  url.searchParams.set("limit", "50");
  url.searchParams.set("dedupe", "1");
  return url.toString();
}

const query = z.object({
  category: z.string(),
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
});

type CellResult = { entries: NearbyEntry[]; attribution: string };

class UpstreamError extends Error {
  constructor(readonly status: number) {
    super("Places provider unavailable");
  }
}
/** One Overpass endpoint ran out of its own time slot. */
class AttemptTimeout extends Error {
  constructor() {
    super("Places provider took too long");
  }
}

function failureClass(e: unknown, budgetSpent: boolean): string {
  if (e instanceof QueueFullError) return "queue_full";
  if (e instanceof TypeError && /Overpass|LocationIQ/.test(e.message)) return "schema";
  if (e instanceof UpstreamError) return e.status === 429 ? "rate_limited" : "http";
  if (budgetSpent || e instanceof AttemptTimeout) return "timeout";
  return "network";
}

export function registerPlacesRoutes(
  app: Express,
  options: PlacesOptions = {},
) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const queue = new ProviderQueue("places", options.spacingMs ?? 1000, 5);
  const limiter = new RateLimiter(options.perMinute ?? 30, 60_000, 10_000, now);
  const cache = new SearchCache<CellResult>(
    options.cacheTtlMs ?? 6 * 3600_000,
    2000,
    now,
  );
  const budgetMs = options.budgetMs ?? 14_000;

  const attemptMs = options.attemptMs ?? 5000;
  const fallbackReserveMs = options.fallbackReserveMs ?? 3500;
  const fallback = resolvePlacesFallback(env);
  const fallbackQueue = new ProviderQueue(
    "places-fallback",
    options.fallbackSpacingMs ?? 1000,
    5,
  );
  const fallbackBudget = sharedProviderBudget(
    app,
    fallback?.key ?? "",
    "places",
    placesFallbackDailyBudget(env),
    now,
  );
  /**
   * V4-POI-03 single-flight: one upstream fetch per `category|cell` at a time. Requests that
   * arrive while it runs wait for the same result; the fetch is cancelled only when every
   * waiting client has gone, or when its own time budget runs out.
   */
  const inflight = new Map<
    string,
    { result: Promise<CellResult>; waiters: number; controller: AbortController }
  >();

  /**
   * Try each Overpass endpoint, each capped at `attemptMs` so one hanging mirror cannot use
   * the whole budget. With a fallback configured, stop early enough to leave it time.
   */
  async function fetchOverpass(
    body: string,
    signal: AbortSignal,
    deadline: number,
  ): Promise<unknown> {
    const urls = overpassUrls(env);
    let last: unknown = new UpstreamError(503);
    for (const url of urls) {
      const left = deadline - Date.now() - (fallback ? fallbackReserveMs : 0);
      if (left < 1000) break;
      const attempt = AbortSignal.any([
        signal,
        AbortSignal.timeout(Math.min(attemptMs, left)),
      ]);
      try {
        return await queue.run(attempt, async () => {
          const r = await fetch(url, {
            method: "POST",
            signal: attempt,
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              Accept: "application/json",
              "User-Agent": serverUserAgent(),
            },
            body: `data=${encodeURIComponent(body)}`,
          });
          if (!r.ok) throw new UpstreamError(r.status);
          return r.json();
        });
      } catch (e) {
        if (signal.aborted) throw e;
        last = attempt.aborted ? new AttemptTimeout() : e;
      }
    }
    throw last;
  }

  /** LocationIQ Nearby (same OSM data) when Overpass is down. Spends its own daily budget. */
  async function fetchFallback(
    category: PlaceCategory,
    cell: [number, number],
    signal: AbortSignal,
  ): Promise<NearbyEntry[]> {
    if (!fallback) throw new UpstreamError(503);
    // Fail fast when the day is spent; the call itself is reserved only once it starts, so a
    // full queue or a cancelled wait never spends quota (V4-POI-03).
    if (!fallbackBudget.available()) throw new UpstreamError(429);
    return fallbackQueue.run(signal, async () => {
      const reservation = fallbackBudget.reserve();
      if (!reservation) throw new UpstreamError(429);
      let r: Response;
      try {
        r = await fetch(buildNearbyRequest(fallback, category, cell), {
          signal,
          headers: { Accept: "application/json", "User-Agent": serverUserAgent() },
        });
      } finally {
        // Sent (or possibly sent): counted, whatever the outcome.
        reservation.commit();
      }
      if (r.status === 404) return []; // LocationIQ answers "nothing nearby" with 404
      if (r.status === 429) {
        const text = await r.text().catch(() => "");
        if (/day/i.test(text)) fallbackBudget.markExhausted();
        throw new UpstreamError(429);
      }
      if (!r.ok) throw new UpstreamError(r.status);
      return mapLocationIqNearby(category, await r.json());
    });
  }

  /** One upstream fetch for a cell: Overpass, then the LocationIQ fallback. */
  async function fetchCell(
    category: PlaceCategory,
    cell: [number, number],
    signal: AbortSignal,
    started: number,
  ): Promise<CellResult> {
    const deadline = started + budgetMs;
    try {
      if (!overpassUrls(env).length) throw new UpstreamError(503);
      const data = await fetchOverpass(overpassQuery(category, cell), signal, deadline);
      return { entries: mapOverpassElements(category, data), attribution: PLACES_ATTRIBUTION };
    } catch (e) {
      if (signal.aborted || !fallback) throw e;
      console.warn(
        JSON.stringify({
          event: "provider_fallback",
          provider: "places",
          from: "overpass",
          class: failureClass(e, false),
          ...(e instanceof UpstreamError ? { status: e.status } : {}),
          durationMs: Date.now() - started,
        }),
      );
      return {
        entries: await fetchFallback(category, cell, signal),
        attribution: fallback.attribution,
      };
    }
  }

  app.get("/api/nexora/places", asyncRoute(async (req, res) => {
    const parsed = query.safeParse(req.query);
    const category = parsed.success ? parsed.data.category : undefined;
    if (!parsed.success || !isPlaceCategory(category)) {
      res.status(400).json({
        error: `Choose a category (${PLACE_CATEGORY_IDS.join(", ")}) and a valid lat/lon.`,
      });
      return;
    }
    const { lat, lon } = parsed.data;
    const from: [number, number] = [lon, lat];
    const radiusM = PLACE_CATEGORIES[category].radiusM;
    // V4-POI-01: every request counts toward the client's limit, cache hits included.
    const limit = limiter.check(req.ip || "guest");
    if (limit.limited) {
      res
        .status(429)
        .setHeader("Retry-After", String(limit.retryAfterS))
        .json({ error: "Please wait a moment before browsing more places." });
      return;
    }
    const cell = nearbyCell(from);
    const key = `${category}|${cell.join(",")}`;
    const cached = cache.get(key);
    if (cached) {
      res.json({
        attribution: cached.attribution,
        places: nearestPlaces(cached.entries, from, undefined, radiusM),
      });
      return;
    }
    if (!overpassUrls(env).length && !fallback) {
      res
        .status(503)
        .json({ error: "Nearby places are switched off on this server." });
      return;
    }
    let flight = inflight.get(key);
    // A flight everyone left is being cancelled: start a fresh one instead of joining it.
    if (!flight || flight.controller.signal.aborted) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), budgetMs);
      const result = fetchCell(category, cell, controller.signal, Date.now())
        .then((r) => {
          cache.set(key, r);
          return r;
        })
        .finally(() => {
          clearTimeout(timer);
          if (inflight.get(key) === created) inflight.delete(key);
        });
      // Every waiter may leave before it settles; never leave a rejection unhandled.
      result.catch(() => {});
      const created = { result, waiters: 0, controller };
      flight = created;
      inflight.set(key, created);
    }
    const mine = flight;
    mine.waiters += 1;
    let left = false;
    res.on("close", () => {
      if (left || res.writableFinished) return;
      left = true;
      mine.waiters -= 1;
      if (mine.waiters <= 0) mine.controller.abort();
    });
    const started = Date.now();
    try {
      const { entries, attribution } = await mine.result;
      if (res.writableEnded) return;
      res.json({
        attribution,
        places: nearestPlaces(entries, from, undefined, radiusM),
      });
    } catch (e) {
      if (res.headersSent || res.writableEnded) return;
      const cls = failureClass(e, mine.controller.signal.aborted);
      console.warn(
        JSON.stringify({
          event: "provider_failure",
          provider: "places",
          class: cls,
          ...(e instanceof UpstreamError ? { status: e.status } : {}),
          durationMs: Date.now() - started,
        }),
      );
      res.status(cls === "schema" ? 502 : 503).json({
        error:
          cls === "queue_full" || cls === "rate_limited"
            ? "Nearby places are busy. Try again in a few seconds."
            : cls === "timeout"
              ? "Nearby places took too long. Try again."
              : "Nearby places are unavailable right now.",
      });
    } finally {
      if (!left) {
        left = true;
        mine.waiters -= 1;
      }
    }
  }));
}
