/**
 * Small controllers behind hooks/use-nexora.ts, kept free of React and React Native
 * so the wiring can be unit tested in Node (QA-002). Relative imports only: vitest
 * has no "@/" alias.
 *
 * - `createLatestOnly()`: one request at a time, where a newer request or a cancel
 *   makes any older reply stale (search, BUG-006).
 * - `createRerouteController()`: builds live reroute requests, keeps the cumulative
 *   visited-stop offset (BUG-002) and picks the timeout from the server state
 *   (BUG-013).
 * - `idleCarGuidance()`: the snapshot published when the phone screen unmounts, so a
 *   crash caught by the ErrorBoundary does not leave the car and lock-screen
 *   surfaces showing a trip that is no longer running (BUG-014).
 * - Nearby places (V4-POI-05..08, V4-PRIV-04): `nearbyAnchor()` decides where
 *   "nearby" is and never falls back to the demo origin; `launchFix()` gets a
 *   position on launch when permission already exists, without prompting;
 *   `nearbyPath()` and `parsePlacesReply()` build the request and check the reply;
 *   `nearbyStatusLine()` is the "Updated 10:42 · near …" line.
 * - `startCheck()`: is the route start close enough to the user to start live
 *   guidance, or should the app offer "Route from your location" (V4-NAV-01)?
 */
import { z } from "zod";
import { haversineM, validateCoord } from "../shared/nexora/domain";
import {
  buildCarGuidance,
  type CarGuidanceSnapshot,
} from "../shared/nexora/car-guidance";
import { remainingStops } from "../shared/nexora/reroute";
import { routeWithinLimits } from "../shared/nexora/route-limits";
import type { ApiClient } from "./nexora-api-core";
import { rerouteTimeoutFor } from "./nexora-api-core";

type Coord = [number, number];

/**
 * Runs tasks so that only the newest one can report back. Starting a new task, or
 * calling `cancel()`, aborts the previous one's signal and drops its result, its
 * error and its settle callback, however late the reply arrives.
 */
export function createLatestOnly() {
  let generation = 0;
  let controller: AbortController | null = null;
  return {
    /** True while the newest task has not settled. */
    inFlight: () => controller !== null,
    cancel() {
      generation += 1;
      controller?.abort();
      controller = null;
    },
    async run<T>(
      task: (signal: AbortSignal) => Promise<T>,
      handlers: {
        onResult: (value: T) => void;
        onError?: (error: unknown) => void;
        /** Called once the newest task settles (not for stale or cancelled ones). */
        onSettled?: () => void;
      },
    ): Promise<void> {
      this.cancel();
      const mine = generation;
      const own = new AbortController();
      controller = own;
      const current = () => mine === generation;
      try {
        const value = await task(own.signal);
        if (current()) handlers.onResult(value);
      } catch (error) {
        if (current()) handlers.onError?.(error);
      } finally {
        if (current()) {
          controller = null;
          handlers.onSettled?.();
        }
      }
    },
  };
}
export type LatestOnly = ReturnType<typeof createLatestOnly>;

export type RerouteTrip<Stop extends { coordinate: Coord }> = {
  destination: Coord | null | undefined;
  /** The trip's original intermediate stops, in order. */
  stops: readonly Stop[];
  mode: string;
  avoid: readonly string[];
};

/**
 * Live reroute wiring. `request()` asks the server for a route from the current
 * position to the stops still ahead; `apply()` commits the visited-stop offset only
 * when the candidate is actually used, and `reset()` starts a new trip.
 */
export function createRerouteController<
  Stop extends { coordinate: Coord },
  R = unknown,
>(api: Pick<ApiClient, "json" | "getState" | "checkIdle">) {
  let visited = 0;
  let pending = 0;
  return {
    /** Stops of the current trip already dropped by applied reroutes. */
    visitedStops: () => visited,
    /** The request body, without sending it. Exposed for tests. */
    body(trip: RerouteTrip<Stop>, from: Coord, passed: number) {
      // `passed` counts stops on the route being followed, which after a reroute no
      // longer includes stops visited earlier, so keep a cumulative offset (BUG-002).
      const { remaining, nextOffset } = remainingStops(trip.stops, visited, passed);
      return {
        nextOffset,
        body: {
          origin: from,
          destination: trip.destination,
          mode: trip.mode,
          ...(remaining.length
            ? { stops: remaining.map((stop) => stop.coordinate) }
            : {}),
          ...(trip.avoid.length && trip.mode === "driving"
            ? { avoid: [...trip.avoid] }
            : {}),
        },
      };
    },
    async request(
      trip: RerouteTrip<Stop>,
      from: Coord,
      passed: number,
    ): Promise<R[]> {
      const { body, nextOffset } = this.body(trip, from, passed);
      pending = nextOffset;
      // A hung reroute must not leave the driver in "rerouting" (BUG-007), but a
      // server that may be asleep gets longer than 10 s (BUG-013).
      const state = api.checkIdle();
      const data = await api.json<{ routes?: R[] }>("/api/nexora/routes", {
        body,
        timeoutMs: rerouteTimeoutFor(state),
      });
      // V6-CAR-01: a reroute over the declared complexity limits is not used.
      return Array.isArray(data?.routes)
        ? data.routes.filter((r) => routeWithinLimits(r as object))
        : [];
    },
    /** The last requested candidate was applied: its stops are now behind us. */
    apply() {
      visited = pending;
    },
    reset() {
      visited = 0;
      pending = 0;
    },
  };
}
export type RerouteController = ReturnType<typeof createRerouteController>;

/**
 * "Nothing running" for the car and lock-screen surfaces. Published from the cleanup
 * of the publishing effect's owner, so an unmount (ErrorBoundary, app teardown)
 * always ends any active card (BUG-014).
 */
export function idleCarGuidance(
  prefs: { muted: boolean; metric: boolean },
  now = Date.now(),
): CarGuidanceSnapshot {
  return buildCarGuidance({
    state: "idle",
    route: null,
    step: null,
    progress: 0,
    paused: false,
    muted: prefs.muted,
    metric: prefs.metric,
    now,
  });
}

/* ------------------------------------------------------------------ */
/* Nearby places                                                       */
/* ------------------------------------------------------------------ */

/** A device position the app has seen, kept in memory only. */
export type DeviceFix = {
  coord: Coord;
  /** Epoch ms the position was measured. */
  at: number;
  accuracyM?: number | null;
};

/** A last fix this old or newer still counts as "where you are" for nearby places. */
export const RECENT_FIX_MS = 30 * 60 * 1000;

export type NearbyAnchor = {
  coord: Coord;
  /** fix: live position; recent-fix: a recent earlier one; map: where the map is. */
  kind: "fix" | "recent-fix" | "map";
  /** Short area label for the list, e.g. "your location" or "Tate Modern". */
  label: string;
};

/**
 * Where "nearby" means (V4-POI-08): the current device fix, else a recent earlier
 * fix (kept after a trip ends), else the visible map centre with a label. Never the
 * demo origin: with none of these there is no anchor, and nothing is requested.
 */
export function nearbyAnchor(input: {
  gps?: Coord | null;
  lastFix?: DeviceFix | null;
  center?: Coord | null;
  centerLabel?: string | null;
  now?: number;
}): NearbyAnchor | null {
  const now = input.now ?? Date.now();
  if (input.gps && validateCoord(input.gps))
    return { coord: input.gps, kind: "fix", label: "your location" };
  const last = input.lastFix;
  if (last && validateCoord(last.coord) && now - last.at <= RECENT_FIX_MS)
    return { coord: last.coord, kind: "recent-fix", label: "your last location" };
  if (input.center && validateCoord(input.center))
    return {
      coord: input.center,
      kind: "map",
      label: input.centerLabel?.trim() || "the map centre",
    };
  return null;
}

/** The ~1 km cell that decides when the home highlights refresh. */
export const anchorCell = (a: NearbyAnchor | null) =>
  a ? `${a.coord[0].toFixed(2)},${a.coord[1].toFixed(2)}` : "none";

/**
 * The places request. Coordinates go at 3 dp (about 100 m): the server snaps to a
 * ~500 m cell anyway, and a 1 m position need not sit in proxy logs (V4-PRIV-04).
 */
export function nearbyPath(category: string, at: Coord): string {
  const lat = at[1].toFixed(3);
  const lon = at[0].toFixed(3);
  return `/api/nexora/places?category=${encodeURIComponent(category)}&lat=${lat}&lon=${lon}`;
}

const placeReplySchema = z.object({
  attribution: z.string().min(1).optional(),
  places: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      subtitle: z.string(),
      coordinate: z
        .tuple([z.number(), z.number()])
        .refine((c) => validateCoord(c as Coord)),
      category: z.string(),
      source: z.string(),
    }),
  ),
});

/** The reply did not have the places shape: an error, not "no places found". */
export class MalformedPlacesReply extends Error {
  constructor() {
    super("Nearby places came back in an unexpected format.");
    this.name = "MalformedPlacesReply";
  }
}

/** Check a places reply and keep its attribution (V4-POI-05). */
export function parsePlacesReply(
  body: unknown,
  fallbackAttribution: string,
): { places: { id: string; name: string; subtitle: string; coordinate: Coord; category: string; source: string }[]; attribution: string } {
  const parsed = placeReplySchema.safeParse(body);
  if (!parsed.success) throw new MalformedPlacesReply();
  return {
    places: parsed.data.places.map((p) => ({
      ...p,
      coordinate: [p.coordinate[0], p.coordinate[1]] as Coord,
    })),
    attribution: parsed.data.attribution ?? fallbackAttribution,
  };
}

export type NearbyStatus = {
  state: "idle" | "loading" | "ready" | "empty" | "error" | "no-location";
  /** Epoch ms of the last successful load. */
  at: number | null;
  /** Area label of the anchor the list belongs to. */
  area: string;
};

const clock = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** One line saying what the nearby list is and how fresh it is (V4-POI-06). */
export function nearbyStatusLine(status: NearbyStatus): string {
  switch (status.state) {
    case "loading":
      return `Finding places near ${status.area}…`;
    case "ready":
      return status.at
        ? `Updated ${clock(status.at)} · near ${status.area}`
        : `Near ${status.area}`;
    case "empty":
      return `Nothing mapped near ${status.area}`;
    case "error":
      return status.at
        ? `Couldn't refresh · last updated ${clock(status.at)} near ${status.area}`
        : `Couldn't load places near ${status.area}`;
    case "no-location":
      return "Tap the location button, or pick a place, to see what's nearby";
    default:
      return "";
  }
}

/* ------------------------------------------------------------------ */
/* Launch fix                                                          */
/* ------------------------------------------------------------------ */

type RawPosition = {
  coords: { longitude: number; latitude: number; accuracy?: number | null };
  timestamp?: number;
} | null;

/** The parts of expo-location `launchFix()` uses, so tests can pass fakes. */
export type LaunchLocationApi = {
  getForegroundPermissionsAsync: () => Promise<{
    status: string;
    canAskAgain?: boolean;
  }>;
  getLastKnownPositionAsync: (o: { maxAge: number }) => Promise<RawPosition>;
  getCurrentPositionAsync: (o: {
    accuracy: number;
    mayShowUserSettingsDialog?: boolean;
  }) => Promise<RawPosition>;
};

export type LaunchPermission = "granted" | "denied" | "blocked" | "undetermined";

export const LAUNCH_LAST_KNOWN_MAX_AGE_MS = 5 * 60 * 1000;
export const LAUNCH_FIX_TIMEOUT_MS = 15000;

/** The promise's value, or null on rejection or after `ms`. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const toFix = (p: RawPosition, now: number): DeviceFix | null => {
  if (!p) return null;
  const coord: Coord = [p.coords.longitude, p.coords.latitude];
  if (!validateCoord(coord)) return null;
  return { coord, at: p.timestamp || now, accuracyM: p.coords.accuracy ?? null };
};

/**
 * On launch: if location is already allowed, report a recent last-known position at
 * once, then a fresh balanced fix. Never asks for permission (V4-POI-08). Returns
 * the permission it read; `onFix` is called up to twice, and `isCurrent()` lets a
 * user action (Locate, Start) win over a late launch fix.
 */
export async function launchFix(
  loc: LaunchLocationApi,
  opts: {
    balancedAccuracy: number;
    onFix: (fix: DeviceFix, fresh: boolean) => void;
    /** Called as soon as the permission is known, before any position. */
    onPermission?: (p: LaunchPermission) => void;
    isCurrent?: () => boolean;
    timeoutMs?: number;
    now?: () => number;
  },
): Promise<LaunchPermission> {
  const now = opts.now ?? Date.now;
  const current = opts.isCurrent ?? (() => true);
  const p = await loc.getForegroundPermissionsAsync().catch(() => null);
  const permission: LaunchPermission = !p
    ? "undetermined"
    : p.status === "granted"
      ? "granted"
      : p.status === "denied"
        ? p.canAskAgain === false
          ? "blocked"
          : "denied"
        : "undetermined";
  if (current()) opts.onPermission?.(permission);
  if (permission !== "granted") return permission;
  const last = toFix(
    await loc
      .getLastKnownPositionAsync({ maxAge: LAUNCH_LAST_KNOWN_MAX_AGE_MS })
      .catch(() => null),
    now(),
  );
  if (last && current()) opts.onFix(last, false);
  const fresh = toFix(
    await withTimeout(
      // Never show Google's Location Accuracy dialog on launch: the user did not ask for it.
      loc.getCurrentPositionAsync({
        accuracy: opts.balancedAccuracy,
        mayShowUserSettingsDialog: false,
      }),
      opts.timeoutMs ?? LAUNCH_FIX_TIMEOUT_MS,
    ),
    now(),
  );
  if (fresh && current()) opts.onFix(fresh, true);
  return "granted";
}

/* ------------------------------------------------------------------ */
/* Live start check                                                    */
/* ------------------------------------------------------------------ */

/** A position this fresh is good enough for the start check. */
export const START_FIX_MAX_AGE_MS = 2 * 60 * 1000;
export const START_FIX_TIMEOUT_MS = 6000;

/**
 * A position for the start check, quickly: a fix the app already has if it is
 * fresh, else the OS last-known position if fresh, else one balanced fix with a
 * short timeout (no Location Accuracy dialog: live.start() has just dealt with it).
 * Null when none arrives in time; the caller then starts as before.
 */
export async function freshFix(
  loc: Pick<LaunchLocationApi, "getLastKnownPositionAsync" | "getCurrentPositionAsync">,
  known: DeviceFix | null,
  opts: { balancedAccuracy: number; timeoutMs?: number; now?: () => number },
): Promise<DeviceFix | null> {
  const now = opts.now ?? Date.now;
  if (known && validateCoord(known.coord) && now() - known.at <= START_FIX_MAX_AGE_MS)
    return known;
  const last = toFix(
    await loc
      .getLastKnownPositionAsync({ maxAge: START_FIX_MAX_AGE_MS })
      .catch(() => null),
    now(),
  );
  if (last) return last;
  return toFix(
    await withTimeout(
      loc.getCurrentPositionAsync({
        accuracy: opts.balancedAccuracy,
        mayShowUserSettingsDialog: false,
      }),
      opts.timeoutMs ?? START_FIX_TIMEOUT_MS,
    ),
    now(),
  );
}

/** Farther than this from the route start, offer "Route from your location". */
export const START_NEAR_M = 200;

/**
 * Is the user near enough to the route start to begin live guidance (V4-NAV-01)?
 * Accuracy is added to the threshold so a rough fix does not trigger the offer.
 * No fix, or no route geometry, means "cannot tell": guidance starts as before.
 */
export function startCheck(
  fix: DeviceFix | null,
  routeStart: Coord | null | undefined,
): { near: true } | { near: false; distanceM: number } {
  if (!fix || !routeStart || !validateCoord(routeStart)) return { near: true };
  const distanceM = haversineM(fix.coord, routeStart);
  const slack = Math.min(Math.max(fix.accuracyM ?? 0, 0), 300);
  return distanceM <= START_NEAR_M + slack
    ? { near: true }
    : { near: false, distanceM };
}
