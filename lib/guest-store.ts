/**
 * Local guest data on this device (V6-DATA-01, V6-DELETE-01).
 *
 * One AsyncStorage key holds saved places, Home/Work, completed trips (only recorded while
 * the history preference is on), demo incident reports and preferences. This module owns:
 *  - a versioned, bounded schema with migration from the unversioned 1.x layout;
 *  - recovery: malformed, oversized or newer-than-known data is loaded as far as it safely
 *    can be, and the original text is copied to a recovery key before anything overwrites it;
 *  - ordered writes: saves run one at a time, and a delete waits for writes in flight and then
 *    drops every write that was queued for data from before the delete, so a late save cannot
 *    bring deleted data back;
 *  - a delete that reports failure truthfully: it resolves only once the keys are confirmed
 *    gone, and throws otherwise so the screen can offer a retry.
 *
 * AsyncStorage is plain app storage, not a secrets vault: nothing secret belongs here. Other
 * app keys (offline maps, traffic layer, live acknowledgement) are separate features with
 * their own controls and are deliberately not touched by the guest-data delete.
 *
 * No React Native import: the storage is injected so this runs in Node tests.
 */
import { validateCoord, type Coord } from "../shared/nexora/domain";

/** Key name kept from 1.x so existing installs keep their data. */
export const GUEST_STORE_KEY = "nexora-local-guest-v1";
/** Untouched copy of stored text that could not be read as-is (malformed/old/future). */
export const GUEST_RECOVERY_KEY = "nexora-local-guest-v1.recovery";
export const GUEST_SCHEMA_VERSION = 2;
export const GUEST_EXPORT_FORMAT = "nexora-local-guest-export";
export const GUEST_EXPORT_VERSION = 2;

export const GUEST_LIMITS = {
  /**
   * Longest stored text that is parsed, measured as JavaScript string length (UTF-16 code
   * units), not UTF-8 bytes. Longer text is kept in the recovery key instead, and the store
   * refuses to write text longer than this, so nothing it writes is unreadable on reload.
   */
  maxTextLength: 2_000_000,
  /**
   * Saved places (Home and Work are separate). Enforced when saving (POSTV6-DATA-01): a new
   * place at the limit is refused with feedback, never written and then trimmed on reload.
   */
  saved: 500,
  /** Same cap the app applies when recording a trip. */
  trips: 50,
  reports: 200,
  text: 300,
} as const;

export type StorageLike = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export type GuestPlace = {
  id: string;
  name: string;
  subtitle: string;
  coordinate: Coord;
  category: string;
  source: string;
};
export type GuestTrip = {
  id: string;
  origin: string;
  destination: string;
  distanceM: number;
  durationS: number;
  completedAt: string;
  simulated: boolean;
};
export type GuestReport = {
  id: string;
  category: string;
  coordinate: Coord;
  observedAt: number;
  expiresAt: number;
  confirmations: number;
  status: "pending" | "approved" | "rejected";
  demo: true;
};
export type GuestData = {
  /** Known preference fields only; the app merges them over its defaults. */
  prefs: Record<string, unknown>;
  saved: GuestPlace[];
  trips: GuestTrip[];
  reports: GuestReport[];
  home: GuestPlace | null;
  work: GuestPlace | null;
};

export type LoadStatus =
  /** Nothing stored. */
  | "empty"
  /** Current schema, every record valid. */
  | "ok"
  /** 1.x unversioned layout, read in full. */
  | "migrated"
  /** Some records or fields were invalid or over the limits and were left out. */
  | "recovered"
  /** Written by a newer app: known fields were read, the rest kept in the recovery key. */
  | "future"
  /** Not readable at all: started empty, the original kept in the recovery key. */
  | "malformed";

export type LoadResult = {
  data: GuestData;
  status: LoadStatus;
  dropped: number;
  /**
   * False when the original could not be backed up first: the app should then not save,
   * so the only copy is not overwritten. (Always true from parseGuestData itself.)
   */
  canSave: boolean;
};

export const emptyGuestData = (): GuestData => ({
  prefs: {},
  saved: [],
  trips: [],
  reports: [],
  home: null,
  work: null,
});

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number = GUEST_LIMITS.text): v is string =>
  typeof v === "string" && v.length <= max;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function place(v: unknown): GuestPlace | null {
  if (!isObj(v)) return null;
  if (!str(v.id) || !v.id || !str(v.name) || !validateCoord(v.coordinate)) return null;
  return {
    id: v.id,
    name: v.name,
    subtitle: str(v.subtitle) ? v.subtitle : "",
    coordinate: [v.coordinate[0], v.coordinate[1]],
    category: str(v.category) ? v.category : "",
    source: str(v.source) ? v.source : "",
  };
}

function trip(v: unknown): GuestTrip | null {
  if (!isObj(v)) return null;
  if (!str(v.id) || !str(v.origin) || !str(v.destination) || !str(v.completedAt))
    return null;
  if (!num(v.distanceM) || v.distanceM < 0 || !num(v.durationS) || v.durationS < 0)
    return null;
  return {
    id: v.id,
    origin: v.origin,
    destination: v.destination,
    distanceM: v.distanceM,
    durationS: v.durationS,
    completedAt: v.completedAt,
    // Unknown means it was not proven to be a live GPS trip.
    simulated: v.simulated !== false,
  };
}

function report(v: unknown): GuestReport | null {
  if (!isObj(v) || v.demo !== true) return null;
  if (!str(v.id) || !str(v.category, 80) || !validateCoord(v.coordinate)) return null;
  if (!num(v.observedAt) || !num(v.expiresAt) || !num(v.confirmations)) return null;
  if (v.status !== "pending" && v.status !== "approved" && v.status !== "rejected")
    return null;
  return {
    id: v.id,
    category: v.category,
    coordinate: [v.coordinate[0], v.coordinate[1]],
    observedAt: v.observedAt,
    expiresAt: v.expiresAt,
    confirmations: Math.max(0, Math.floor(v.confirmations)),
    status: v.status,
    demo: true,
  };
}

const PREF_FIELDS: Record<string, (v: unknown) => boolean> = {
  dark: (v) => typeof v === "boolean",
  metric: (v) => typeof v === "boolean",
  reducedMotion: (v) => typeof v === "boolean",
  history: (v) => typeof v === "boolean",
  onboardingSeen: (v) => typeof v === "boolean",
  routeMode: (v) => v === "automatic" || v === "ask" || v === "locked",
  // normaliseMapView in the app decides what an unknown value means.
  mapView: (v) => typeof v === "string" && v.length <= 20,
};

function prefsOf(v: unknown): { prefs: Record<string, unknown>; dropped: number } {
  const prefs: Record<string, unknown> = {};
  let dropped = 0;
  if (!isObj(v)) return { prefs, dropped: v === undefined ? 0 : 1 };
  for (const [k, value] of Object.entries(v)) {
    const ok = PREF_FIELDS[k];
    if (ok && ok(value)) prefs[k] = value;
    else dropped += 1;
  }
  return { prefs, dropped };
}

function list<T>(v: unknown, item: (x: unknown) => T | null, max: number) {
  const out: T[] = [];
  let dropped = 0;
  if (v === undefined || v === null) return { out, dropped };
  if (!Array.isArray(v)) return { out, dropped: 1 };
  // Bounded loop: never more than `max` kept, and a huge array is not copied.
  for (let i = 0; i < v.length; i++) {
    if (out.length >= max) {
      dropped += v.length - i;
      break;
    }
    const x = item(v[i]);
    if (x) out.push(x);
    else dropped += 1;
  }
  return { out, dropped };
}

/** Read stored text. Never throws; see LoadStatus for what each outcome means. */
export function parseGuestData(raw: string | null): LoadResult {
  if (raw === null || raw === "") return { data: emptyGuestData(), status: "empty", dropped: 0, canSave: true };
  if (raw.length > GUEST_LIMITS.maxTextLength)
    return { data: emptyGuestData(), status: "malformed", dropped: 1, canSave: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { data: emptyGuestData(), status: "malformed", dropped: 1, canSave: true };
  }
  if (!isObj(parsed)) return { data: emptyGuestData(), status: "malformed", dropped: 1, canSave: true };
  const version = parsed.schemaVersion;
  const future = num(version) && version > GUEST_SCHEMA_VERSION;
  const legacy = version === undefined;
  if (!legacy && !future && version !== GUEST_SCHEMA_VERSION)
    return { data: emptyGuestData(), status: "malformed", dropped: 1, canSave: true };

  const p = prefsOf(parsed.prefs);
  const saved = list(parsed.saved, place, GUEST_LIMITS.saved);
  const trips = list(parsed.trips, trip, GUEST_LIMITS.trips);
  const reports = list(parsed.reports, report, GUEST_LIMITS.reports);
  const home = parsed.home == null ? null : place(parsed.home);
  const work = parsed.work == null ? null : place(parsed.work);
  const dropped =
    p.dropped +
    saved.dropped +
    trips.dropped +
    reports.dropped +
    (parsed.home != null && !home ? 1 : 0) +
    (parsed.work != null && !work ? 1 : 0);
  const data: GuestData = {
    prefs: p.prefs,
    saved: saved.out,
    trips: trips.out,
    reports: reports.out,
    home,
    work,
  };
  const status: LoadStatus = future
    ? "future"
    : dropped
      ? "recovered"
      : legacy
        ? "migrated"
        : "ok";
  return { data, status, dropped, canSave: true };
}

export function serialiseGuestData(data: GuestData): string {
  return JSON.stringify({ schemaVersion: GUEST_SCHEMA_VERSION, ...data });
}

/** The user-facing export: versioned, and says plainly what it is and is not. */
export function guestExport(data: GuestData, now: Date = new Date()): string {
  return JSON.stringify(
    {
      format: GUEST_EXPORT_FORMAT,
      formatVersion: GUEST_EXPORT_VERSION,
      exportedAt: now.toISOString(),
      storage: "local guest only",
      ...data,
    },
    null,
    2,
  );
}

export class GuestDeleteError extends Error {
  constructor(message = "Local data could not be deleted.") {
    super(message);
    this.name = "GuestDeleteError";
  }
}

/**
 * Saving or unsaving one place (POSTV6-DATA-01). A place already saved (same id) is removed,
 * so a duplicate is never added. A new place when the list is full is refused ("full") and
 * the list is returned unchanged: the caller tells the user instead of reporting success.
 */
export type SavedToggle = "added" | "removed" | "full";
export function toggleSavedPlace<T extends { id: string }>(
  list: readonly T[],
  place: T,
  limit: number = GUEST_LIMITS.saved,
): { list: T[]; outcome: SavedToggle } {
  if (list.some((p) => p.id === place.id))
    return { list: list.filter((p) => p.id !== place.id), outcome: "removed" };
  if (list.length >= limit) return { list: [...list], outcome: "full" };
  return { list: [...list, place], outcome: "added" };
}

/** A write refused because reloading it would not give back the same data. */
export class GuestCapacityError extends Error {
  constructor(
    readonly reason: "saved" | "size",
    message = reason === "saved"
      ? `More than ${GUEST_LIMITS.saved} saved places cannot be stored.`
      : "Local data is too large to store.",
  ) {
    super(message);
    this.name = "GuestCapacityError";
  }
}

/** A save that was not written because a delete started after it was requested. */
export const SAVE_SUPERSEDED = "superseded" as const;

export function createGuestStore(storage: StorageLike) {
  /** Bumped by every delete: writes requested before it are dropped. */
  let epoch = 0;
  let deleting: Promise<void> | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  function enqueue<T>(job: () => Promise<T>): Promise<T> {
    const next = chain.then(job, job);
    chain = next.catch(() => undefined);
    return next;
  }

  return {
    /**
     * Load and, when the stored text could not be used as-is, keep the original in the
     * recovery key (only if no earlier recovery copy exists) before any save overwrites it.
     */
    async load(): Promise<LoadResult> {
      const raw = await storage.getItem(GUEST_STORE_KEY);
      const result = parseGuestData(raw);
      if (raw && result.status !== "ok" && result.status !== "empty") {
        try {
          if ((await storage.getItem(GUEST_RECOVERY_KEY)) === null)
            await storage.setItem(GUEST_RECOVERY_KEY, raw);
        } catch {
          // Could not keep a copy: do not let a save overwrite the only one.
          return { ...result, canSave: false };
        }
      }
      return result;
    },

    /**
     * Write the whole guest record, in order. Resolves "superseded" if a delete won. Rejects
     * with GuestCapacityError, writing nothing, when the record is over a limit that loading
     * would enforce: what is stored is always what reloads (the previous copy stays as it was).
     */
    save(data: GuestData): Promise<"saved" | typeof SAVE_SUPERSEDED> {
      const mine = epoch;
      if (deleting) return Promise.resolve(SAVE_SUPERSEDED);
      if (data.saved.length > GUEST_LIMITS.saved)
        return Promise.reject(new GuestCapacityError("saved"));
      const text = serialiseGuestData(data);
      if (text.length > GUEST_LIMITS.maxTextLength)
        return Promise.reject(new GuestCapacityError("size"));
      return enqueue(async () => {
        if (mine !== epoch || deleting) return SAVE_SUPERSEDED;
        await storage.setItem(GUEST_STORE_KEY, text);
        return "saved" as const;
      });
    },

    /** Delete in progress: saves are dropped until it settles. */
    isDeleting: () => deleting !== null,

    /**
     * Delete the guest record and its recovery copy. Resolves only when both are confirmed
     * gone; throws GuestDeleteError otherwise (data may be partly deleted: retry is safe).
     * A delete already in progress is shared, not repeated.
     */
    delete(): Promise<void> {
      if (deleting) return deleting;
      epoch += 1;
      const run = enqueue(async () => {
        try {
          await storage.removeItem(GUEST_STORE_KEY);
          await storage.removeItem(GUEST_RECOVERY_KEY);
          const left =
            (await storage.getItem(GUEST_STORE_KEY)) ??
            (await storage.getItem(GUEST_RECOVERY_KEY));
          if (left !== null) throw new GuestDeleteError();
        } catch (e) {
          throw e instanceof GuestDeleteError ? e : new GuestDeleteError();
        }
      });
      deleting = run.finally(() => {
        deleting = null;
      });
      return deleting;
    },
  };
}
export type GuestStore = ReturnType<typeof createGuestStore>;
