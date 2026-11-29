/**
 * The app side of the map page bridge (V6-MAP-02, V5-MAP-01 residual). Pure, so the lifecycle
 * tests can drive it without React Native or a WebView.
 *
 * Commands (zoom in/out) are one-time events, not state. Before V6 the hook left the last
 * command in MapData and both map pages ran `d.command` on every update, so one tap could zoom
 * again on a GPS fix, a traffic refresh, a theme change, a remount, Retry or a 2D/3D/offline
 * switch. Now:
 * - each tap gets a fresh, increasing `id`, so two identical taps are two commands;
 * - JourneyMap sends a command to a page at most once ({@link mapUpdatePayload}) and then tells
 *   the hook, which clears it, so a new page (or a remounted JourneyMap) never sees it;
 * - the pages also drop a `commandId` they already ran (belt and braces for the 3D page, which
 *   re-renders its last update after a style change).
 * Offline pack shells downloaded before V6 only know `command`; they still zoom once, because
 * the field is only present in the one update that carries a new command.
 */
import type { Coord } from "./domain";

export type MapCommandAction = "zoomIn" | "zoomOut";
export type MapCommand = { id: number; action: MapCommandAction };

export function isMapCommandAction(value: unknown): value is MapCommandAction {
  return value === "zoomIn" || value === "zoomOut";
}

/**
 * What JourneyMap posts to the page for one update. `command` is passed through only when it
 * has not been sent before; `sent` is then its id, which the caller records and acknowledges.
 */
export function mapUpdatePayload<T extends { command?: MapCommand | null }>(
  data: T,
  lastSentId: number,
): {
  payload: Omit<T, "command"> & { command?: MapCommandAction; commandId?: number };
  sent: number | null;
} {
  const { command, ...rest } = data;
  if (
    command &&
    Number.isSafeInteger(command.id) &&
    command.id > lastSentId &&
    isMapCommandAction(command.action)
  )
    return {
      payload: { ...rest, command: command.action, commandId: command.id },
      sent: command.id,
    };
  return { payload: rest, sent: null };
}

/** A pin from the page: two finite numbers, longitude and latitude in WGS84 range. */
export function validPinCoordinate(value: unknown): Coord | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [lng, lat] = value;
  if (typeof lng !== "number" || typeof lat !== "number") return null;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
  return [lng, lat];
}

/** Largest offline pack read the page may ask for in one message (16 MiB). */
export const MAX_PACK_READ_BYTES = 16 * 1024 * 1024;

export type MapPageMessage =
  | { type: "ready" }
  | { type: "no3d"; reason: "webgl" | "load" }
  | { type: "pin"; coordinate: Coord }
  | { type: "place"; id: string }
  | { type: "network"; online: boolean }
  | { type: "bytes"; id: number; offset: number; length: number };

/** Checks one message from a map page. Anything malformed or out of range is dropped. */
export function parseMapMessage(raw: unknown): MapPageMessage | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case "ready":
      return { type: "ready" };
    case "no3d":
      return { type: "no3d", reason: m.reason === "webgl" ? "webgl" : "load" };
    case "pin": {
      const coordinate = validPinCoordinate(m.coordinate);
      return coordinate ? { type: "pin", coordinate } : null;
    }
    case "place":
      return typeof m.id === "string" && m.id.length > 0 && m.id.length <= 1000
        ? { type: "place", id: m.id }
        : null;
    case "network":
      return { type: "network", online: Boolean(m.online) };
    case "bytes":
      return Number.isInteger(m.id) &&
        Number.isInteger(m.offset) &&
        (m.offset as number) >= 0 &&
        Number.isInteger(m.length) &&
        (m.length as number) > 0 &&
        (m.length as number) <= MAX_PACK_READ_BYTES
        ? {
            type: "bytes",
            id: m.id as number,
            offset: m.offset as number,
            length: m.length as number,
          }
        : null;
    default:
      return null;
  }
}

/**
 * Page identity for the native WebView. Each WebView instance is keyed by its page key and its
 * onMessage passes that key; a message is acted on only while that page is still the current
 * one, so a late "ready", "no3d" or "pin" from a replaced page (Retry, 2D/3D switch, offline
 * fallback, a re-downloaded offline shell) cannot mark the new page ready or drop a pin.
 */
export function isCurrentPage(pageKey: string, currentKey: string): boolean {
  return pageKey === currentKey;
}

/**
 * A stable id per offline pack object. Re-downloading a region keeps its regionId but opens a
 * new pack (new shell html, new reader), which must be a new page: same-key reuse would keep
 * the old page's `ready` and inject updates into a page that has not loaded yet.
 */
const packIds = new WeakMap<object, number>();
let nextPackId = 0;
export function packInstanceId(pack: object): number {
  let id = packIds.get(pack);
  if (id === undefined) {
    id = ++nextPackId;
    packIds.set(pack, id);
  }
  return id;
}

/**
 * The page key JourneyMap gives each map page (the WebView / iframe `key`, the bridge page and
 * the load-timer effect dependency). POSTV6-MAP-01: every source includes the Retry `attempt`.
 * Before, the offline key was only region + pack instance, so with "Use offline map" on and the
 * same installed pack, Retry left the key unchanged: the failed WebView was not remounted, the
 * pack shell was not reloaded and no new load timers started, so Retry did nothing.
 */
export function mapPageKey(input: {
  offline: boolean;
  regionId?: string;
  packId?: number;
  view: string;
  engine: string;
  attempt: number;
}): string {
  return input.offline
    ? `offline-${input.regionId}-${input.packId ?? 0}-${input.attempt}`
    : `online-${input.view}-${input.engine}-${input.attempt}`;
}

/**
 * The per-map bridge state JourneyMap keeps for its whole life (across every page it shows):
 * which page is current, and the newest command id already sent to any page.
 */
export function createMapBridge() {
  let currentPage = "";
  let lastSent = 0;
  return {
    /** Call in the same commit that shows page `key` (JourneyMap: a layout effect on mode). */
    setPage(key: string) {
      currentPage = key;
    },
    get currentPage() {
      return currentPage;
    },
    /** A message from page `pageKey`, checked; null if stale or malformed. */
    accept(raw: unknown, pageKey: string): MapPageMessage | null {
      if (!isCurrentPage(pageKey, currentPage)) return null;
      return parseMapMessage(raw);
    },
    /** The update to post now. A command is included once, ever; `sent` is then its id. */
    update<T extends { command?: MapCommand | null }>(data: T) {
      const result = mapUpdatePayload(data, lastSent);
      if (result.sent !== null) lastSent = result.sent;
      return result;
    },
  };
}
export type MapBridge = ReturnType<typeof createMapBridge>;

/**
 * The owner's state after the map reports command `id` sent: cleared, unless a newer tap has
 * already replaced it (that one is still to be sent).
 */
export function clearSentCommand(
  current: MapCommand | null,
  sentId: number,
): MapCommand | null {
  return current && current.id <= sentId ? null : current;
}
