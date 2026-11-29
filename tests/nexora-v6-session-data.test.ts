import { describe, expect, it } from "vitest";
import { createLockCardController, type LockCard } from "../lib/car/lock-screen-card";
import {
  createGuestStore,
  GUEST_LIMITS,
  GUEST_RECOVERY_KEY,
  GUEST_SCHEMA_VERSION,
  GUEST_STORE_KEY,
  GuestCapacityError,
  GuestDeleteError,
  guestExport,
  toggleSavedPlace,
  parseGuestData,
  emptyGuestData,
  type StorageLike,
} from "../lib/guest-store";
import {
  coordBounds,
  DISPLAY_SIMPLIFY,
  maxOf,
  minOf,
  ROUTE_LIMITS,
  routeWithinLimits,
  simplifyForDisplay,
} from "../shared/nexora/route-limits";
import { osrmSchema } from "../shared/nexora/provider";
import { readJsonBounded, ReplyTooLargeError } from "../server/nexora/bounded-json";
import type { Coord } from "../shared/nexora/domain";

/** A promise you resolve or reject by hand. */
function deferred<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

/* ------------------------------------------------------------------ */
/* V6-NOTIF-01                                                         */
/* ------------------------------------------------------------------ */

function fakeNotifications() {
  const log: string[] = [];
  let visible: LockCard | null = null;
  const gates = {
    permission: null as ReturnType<typeof deferred<boolean>> | null,
    schedule: null as ReturnType<typeof deferred<void>> | null,
  };
  let granted = true;
  let failDismiss = 0;
  const port = {
    mayShow: async () => {
      log.push("permission?");
      if (gates.permission) return gates.permission.promise;
      return granted;
    },
    schedule: async (c: LockCard) => {
      log.push(`schedule ${c.title}`);
      if (gates.schedule) await gates.schedule.promise;
      visible = c;
    },
    dismiss: async () => {
      log.push("dismiss");
      if (failDismiss > 0) {
        failDismiss -= 1;
        throw new Error("dismiss failed");
      }
      visible = null;
    },
  };
  return {
    port,
    log,
    gates,
    visible: () => visible,
    setGranted: (g: boolean) => {
      granted = g;
    },
    failNextDismiss: () => {
      failDismiss += 1;
    },
  };
}
const card = (title: string): LockCard => ({ title, body: "b" });

describe("lock-screen card ordering (V6-NOTIF-01)", () => {
  it("guidance ending during a delayed permission read schedules nothing", async () => {
    const n = fakeNotifications();
    const c = createLockCardController(n.port);
    await c.want(null); // startup clears any card left by a previous process
    n.gates.permission = deferred<boolean>();
    const showing = c.want(card("Turn left"));
    await tick();
    void c.want(null); // guidance ends while permission is pending
    n.gates.permission.resolve(true);
    n.gates.permission = null;
    await showing;
    await c.idle();
    expect(n.log.filter((l) => l.startsWith("schedule"))).toEqual([]);
    expect(n.visible()).toBeNull();
  });

  it("guidance ending during a delayed schedule dismisses after it, never before", async () => {
    const n = fakeNotifications();
    const c = createLockCardController(n.port);
    await c.want(null);
    n.log.length = 0;
    n.gates.schedule = deferred();
    void c.want(card("Turn left"));
    await tick();
    expect(n.log).toEqual(["permission?", "schedule Turn left"]);
    void c.want(null);
    await tick();
    // The dismiss waits for the schedule in flight.
    expect(n.log).not.toContain("dismiss");
    n.gates.schedule.resolve();
    n.gates.schedule = null;
    await c.idle();
    expect(n.log.at(-1)).toBe("dismiss");
    expect(n.visible()).toBeNull();
  });

  it("a rapid next session shows only the newest instruction", async () => {
    const n = fakeNotifications();
    const c = createLockCardController(n.port);
    await c.want(null);
    n.gates.permission = deferred<boolean>();
    void c.want(card("Trip 1: turn left"));
    await tick();
    void c.want(null); // trip 1 ends
    void c.want(card("Trip 2: head north")); // trip 2 starts, app still in background
    n.gates.permission.resolve(true);
    n.gates.permission = null;
    await c.idle();
    expect(n.log.filter((l) => l.startsWith("schedule"))).toEqual([
      "schedule Trip 2: head north",
    ]);
    expect(n.visible()?.title).toBe("Trip 2: head north");
  });

  it("an instruction that moved on mid-schedule is replaced, not left behind", async () => {
    const n = fakeNotifications();
    const c = createLockCardController(n.port);
    await c.want(null);
    n.gates.schedule = deferred();
    void c.want(card("In 300 m turn left"));
    await tick();
    void c.want(card("In 100 m turn left"));
    n.gates.schedule.resolve();
    n.gates.schedule = null;
    await c.idle();
    expect(n.visible()?.title).toBe("In 100 m turn left");
  });

  it("foreground return clears; identical updates do not re-post", async () => {
    const n = fakeNotifications();
    const c = createLockCardController(n.port);
    await c.want(card("Turn left"));
    await c.want(card("Turn left"));
    expect(n.log.filter((l) => l.startsWith("schedule"))).toHaveLength(1);
    await c.want(null);
    expect(n.visible()).toBeNull();
  });

  it("permission denied shows nothing; a failed dismiss is retried on the next end", async () => {
    const n = fakeNotifications();
    const c = createLockCardController(n.port);
    n.setGranted(false);
    await c.want(card("Turn left"));
    expect(n.visible()).toBeNull();
    n.setGranted(true);
    await c.want(card("Turn right"));
    expect(n.visible()?.title).toBe("Turn right");
    n.failNextDismiss();
    await c.want(null);
    expect(n.visible()?.title).toBe("Turn right");
    await c.want(card("x"));
    await c.want(null);
    expect(n.visible()).toBeNull();
  });

  it("the native module routes every show/clear through the controller", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/car/lock-screen-guidance.ts", "utf8");
    expect(src).toContain("createLockCardController");
    expect(src).not.toMatch(/let shown\b/);
    expect(src.match(/scheduleNotificationAsync/g)).toHaveLength(1);
  });
});

/* ------------------------------------------------------------------ */
/* V6-DATA-01 / V6-DELETE-01                                           */
/* ------------------------------------------------------------------ */

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const calls: string[] = [];
  const gates = {
    set: null as ReturnType<typeof deferred<void>> | null,
  };
  const fail = { remove: 0, get: 0, set: 0, keepAfterRemove: false };
  const storage: StorageLike = {
    async getItem(k) {
      if (fail.get > 0) {
        fail.get -= 1;
        throw new Error("get failed");
      }
      return map.has(k) ? map.get(k)! : null;
    },
    async setItem(k, v) {
      calls.push(`set ${k}`);
      if (gates.set) await gates.set.promise;
      if (fail.set > 0) {
        fail.set -= 1;
        throw new Error("set failed");
      }
      map.set(k, v);
    },
    async removeItem(k) {
      calls.push(`remove ${k}`);
      if (fail.remove > 0) {
        fail.remove -= 1;
        throw new Error("remove failed");
      }
      if (!fail.keepAfterRemove) map.delete(k);
    },
  };
  return { storage, map, calls, gates, fail };
}

const placeA = {
  id: "p1",
  name: "Tate Modern",
  subtitle: "Bankside",
  coordinate: [-0.0994, 51.5076] as Coord,
  category: "museum",
  source: "OSM",
};
const v1Payload = {
  prefs: { dark: true, metric: true, history: true, mapView: "3d", routeMode: "ask" },
  saved: [placeA],
  trips: [
    {
      id: "t1",
      origin: "King's Cross",
      destination: "Tate Modern",
      distanceM: 5000,
      durationS: 900,
      completedAt: "2026-11-27T10:00:00.000Z",
      simulated: false,
    },
  ],
  reports: [],
  home: { ...placeA, id: "home" },
  work: null,
};

describe("guest data schema (V6-DATA-01)", () => {
  it("migrates the unversioned 1.x layout without losing anything", () => {
    const r = parseGuestData(JSON.stringify(v1Payload));
    expect(r.status).toBe("migrated");
    expect(r.data.saved).toEqual([placeA]);
    expect(r.data.home?.id).toBe("home");
    expect(r.data.trips[0].simulated).toBe(false);
    expect(r.data.prefs).toEqual(v1Payload.prefs);
  });

  it("round-trips the current schema", () => {
    const store = createGuestStore(memoryStorage().storage);
    void store;
    const text = JSON.stringify({ schemaVersion: GUEST_SCHEMA_VERSION, ...v1Payload });
    const r = parseGuestData(text);
    expect(r.status).toBe("ok");
    expect(r.dropped).toBe(0);
  });

  it("keeps valid records and drops invalid ones from damaged data", () => {
    const r = parseGuestData(
      JSON.stringify({
        ...v1Payload,
        saved: [placeA, { id: "bad", name: "x", coordinate: [999, 0] }, "junk"],
        prefs: { dark: "yes", metric: true },
      }),
    );
    expect(r.status).toBe("recovered");
    expect(r.data.saved).toEqual([placeA]);
    expect(r.data.prefs).toEqual({ metric: true });
    expect(r.dropped).toBe(3);
  });

  it("bounds every list", () => {
    const many = Array.from({ length: GUEST_LIMITS.saved + 50 }, (_, i) => ({
      ...placeA,
      id: `p${i}`,
    }));
    const r = parseGuestData(JSON.stringify({ ...v1Payload, saved: many }));
    expect(r.data.saved).toHaveLength(GUEST_LIMITS.saved);
    expect(r.status).toBe("recovered");
    expect(parseGuestData("x".repeat(GUEST_LIMITS.maxTextLength + 1)).status).toBe("malformed");
  });

  it("reads known fields from a newer app's data and flags it", () => {
    const r = parseGuestData(
      JSON.stringify({ ...v1Payload, schemaVersion: 99, newThing: { a: 1 } }),
    );
    expect(r.status).toBe("future");
    expect(r.data.saved).toEqual([placeA]);
  });

  it("keeps the original text before anything can overwrite malformed, old or future data", async () => {
    for (const raw of ["{not json", JSON.stringify({ ...v1Payload, schemaVersion: 99 })]) {
      const m = memoryStorage({ [GUEST_STORE_KEY]: raw });
      const store = createGuestStore(m.storage);
      const r = await store.load();
      expect(r.canSave).toBe(true);
      expect(m.map.get(GUEST_RECOVERY_KEY)).toBe(raw);
      await store.save(r.data);
      expect(m.map.get(GUEST_RECOVERY_KEY)).toBe(raw);
      expect(JSON.parse(m.map.get(GUEST_STORE_KEY)!).schemaVersion).toBe(GUEST_SCHEMA_VERSION);
    }
  });

  it("an earlier recovery copy is never replaced", async () => {
    const m = memoryStorage({ [GUEST_STORE_KEY]: "{bad", [GUEST_RECOVERY_KEY]: "first" });
    await createGuestStore(m.storage).load();
    expect(m.map.get(GUEST_RECOVERY_KEY)).toBe("first");
  });

  it("refuses saving when the original could not be backed up", async () => {
    const m = memoryStorage({ [GUEST_STORE_KEY]: "{bad" });
    m.fail.set = 1;
    const r = await createGuestStore(m.storage).load();
    expect(r.canSave).toBe(false);
    expect(m.map.get(GUEST_STORE_KEY)).toBe("{bad");
  });

  it("the app does not save after a failed load", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("hooks/use-nexora.ts", "utf8");
    expect(src).toContain("hydratedRef.current = canSave;");
    expect(src).not.toMatch(/finally\(\(\) => \{\s*hydratedRef\.current = true/);
  });

  it("the export is versioned and says what it is", () => {
    const out = JSON.parse(guestExport(emptyGuestData(), new Date(0)));
    expect(out.format).toBe("nexora-local-guest-export");
    expect(out.formatVersion).toBe(2);
    expect(out.exportedAt).toBe("1970-01-01T00:00:00.000Z");
    expect(out.storage).toBe("local guest only");
  });
});

/* ------------------------------------------------------------------ */
/* POSTV6-DATA-01: saved places capacity is enforced when saving        */
/* ------------------------------------------------------------------ */

const placesN = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({ ...placeA, id: `p${from + i}`, name: `Place ${from + i}` }));
const withSaved = (n: number) => ({ ...emptyGuestData(), saved: placesN(n) });
const newPlace = { ...placeA, id: "new", name: "New place" };

describe("saved places capacity (POSTV6-DATA-01)", () => {
  it("499 saved: a new place is added, reaching exactly the limit", () => {
    const r = toggleSavedPlace(placesN(499), newPlace);
    expect(r.outcome).toBe("added");
    expect(r.list).toHaveLength(GUEST_LIMITS.saved);
    expect(r.list.at(-1)).toEqual(newPlace);
  });

  it("500 saved: a new place is refused and the list is unchanged", () => {
    const before = placesN(500);
    const r = toggleSavedPlace(before, newPlace);
    expect(r.outcome).toBe("full");
    expect(r.list).toEqual(before);
    expect(before).toHaveLength(500);
  });

  it("at the limit, unsaving still works and frees one slot for a new save", () => {
    const removed = toggleSavedPlace(placesN(500), { ...placeA, id: "p7" });
    expect(removed.outcome).toBe("removed");
    expect(removed.list).toHaveLength(499);
    expect(removed.list.some((p) => p.id === "p7")).toBe(false);
    const added = toggleSavedPlace(removed.list, newPlace);
    expect(added.outcome).toBe("added");
    expect(added.list).toHaveLength(500);
  });

  it("a duplicate save never adds a second copy, at or below the limit", () => {
    for (const n of [1, 499, 500]) {
      const r = toggleSavedPlace(placesN(n), { ...placeA, id: "p0" });
      expect(r.outcome).toBe("removed");
      expect(r.list.filter((p) => p.id === "p0")).toHaveLength(0);
      expect(r.list).toHaveLength(n - 1);
    }
  });

  it("500 saved: stored, exported and reloaded results agree", async () => {
    const m = memoryStorage();
    const store = createGuestStore(m.storage);
    const data = withSaved(500);
    expect(await store.save(data)).toBe("saved");
    const reloaded = await createGuestStore(m.storage).load();
    expect(reloaded.status).toBe("ok");
    expect(reloaded.dropped).toBe(0);
    expect(reloaded.data.saved).toEqual(data.saved);
    expect(JSON.parse(m.map.get(GUEST_STORE_KEY)!).saved).toHaveLength(500);
    expect(JSON.parse(guestExport(reloaded.data)).saved).toEqual(data.saved);
    expect(m.map.has(GUEST_RECOVERY_KEY)).toBe(false);
  });

  it("501 saved is refused by the store: nothing written, the previous copy and other keys kept", async () => {
    const prior = JSON.stringify({ schemaVersion: GUEST_SCHEMA_VERSION, ...withSaved(500) });
    const m = memoryStorage({ [GUEST_STORE_KEY]: prior, "other-feature": "keep" });
    const store = createGuestStore(m.storage);
    const err = await store.save(withSaved(501)).catch((e) => e);
    expect(err).toBeInstanceOf(GuestCapacityError);
    expect(err.reason).toBe("saved");
    expect(m.calls).toEqual([]);
    expect(m.map.get(GUEST_STORE_KEY)).toBe(prior);
    expect(m.map.get("other-feature")).toBe("keep");
    // The queue is not poisoned: the next valid save is written.
    expect(await store.save(withSaved(500))).toBe("saved");
  });

  it("an existing 501-place record (older app) loads 500 and keeps the full original as recovery", async () => {
    const raw = JSON.stringify({ schemaVersion: GUEST_SCHEMA_VERSION, ...withSaved(501) });
    const m = memoryStorage({ [GUEST_STORE_KEY]: raw });
    const store = createGuestStore(m.storage);
    const r = await store.load();
    expect(r.status).toBe("recovered");
    expect(r.dropped).toBe(1);
    expect(r.data.saved).toHaveLength(500);
    expect(m.map.get(GUEST_RECOVERY_KEY)).toBe(raw);
    expect(toggleSavedPlace(r.data.saved, newPlace).outcome).toBe("full");
    await store.save(r.data);
    expect(m.map.get(GUEST_RECOVERY_KEY)).toBe(raw);
  });

  it("a legacy 1.x record at the limit migrates in full and is then full", () => {
    const r = parseGuestData(JSON.stringify({ ...v1Payload, saved: placesN(500) }));
    expect(r.status).toBe("migrated");
    expect(r.data.saved).toHaveLength(500);
    expect(toggleSavedPlace(r.data.saved, newPlace).outcome).toBe("full");
  });

  it("delete then save: the store accepts a fresh list after deleting a full one", async () => {
    const m = memoryStorage();
    const store = createGuestStore(m.storage);
    await store.save(withSaved(500));
    await store.delete();
    const fresh = toggleSavedPlace(emptyGuestData().saved, newPlace);
    expect(fresh.outcome).toBe("added");
    expect(await store.save({ ...emptyGuestData(), saved: fresh.list })).toBe("saved");
    const r = await createGuestStore(m.storage).load();
    expect(r.data.saved).toEqual([newPlace]);
  });

  it("a failed storage write rejects as a storage error, keeps the old copy, and a retry is written", async () => {
    const prior = JSON.stringify({ schemaVersion: GUEST_SCHEMA_VERSION, ...withSaved(499) });
    const m = memoryStorage({ [GUEST_STORE_KEY]: prior });
    m.fail.set = 1;
    const store = createGuestStore(m.storage);
    const err = await store.save(withSaved(500)).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(GuestCapacityError);
    expect(m.map.get(GUEST_STORE_KEY)).toBe(prior);
    expect(await store.save(withSaved(500))).toBe("saved");
    expect((await createGuestStore(m.storage).load()).data.saved).toHaveLength(500);
  });

  it("text that would be unreadable on reload is never written", async () => {
    const m = memoryStorage();
    const store = createGuestStore(m.storage);
    const huge = { ...emptyGuestData(), prefs: { pad: "x".repeat(GUEST_LIMITS.maxTextLength) } };
    const err = await store.save(huge).catch((e) => e);
    expect(err).toBeInstanceOf(GuestCapacityError);
    expect(err.reason).toBe("size");
    expect(m.map.has(GUEST_STORE_KEY)).toBe(false);
  });

  it("the app checks capacity before saving and says so instead of reporting success", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("hooks/use-nexora.ts", "utf8");
    const fn = src.slice(src.indexOf("function savePlace("), src.indexOf("function inject("));
    expect(fn).toContain("toggleSavedPlace(saved, place)");
    expect(fn.indexOf('outcome === "full"')).toBeLessThan(fn.indexOf("setSaved("));
    expect(fn).toMatch(/Saved places are full/);
    expect(fn).not.toMatch(/\[\.\.\.prev, place\]/);
  });
});

describe("guest data delete (V6-DELETE-01)", () => {
  it("a write in flight when delete starts cannot bring the data back", async () => {
    const m = memoryStorage();
    const store = createGuestStore(m.storage);
    await store.load();
    m.gates.set = deferred();
    const writing = store.save({ ...emptyGuestData(), saved: [placeA] });
    const queued = store.save({ ...emptyGuestData(), saved: [placeA, placeA] });
    await tick();
    const deleting = store.delete();
    const during = store.save({ ...emptyGuestData(), saved: [placeA] });
    m.gates.set.resolve();
    m.gates.set = null;
    expect(await writing).toBe("saved");
    expect(await queued).toBe("superseded");
    expect(await during).toBe("superseded");
    await deleting;
    expect(m.map.has(GUEST_STORE_KEY)).toBe(false);
    // Restart: a fresh store on the same device storage finds nothing.
    const after = await createGuestStore(m.storage).load();
    expect(after.status).toBe("empty");
  });

  it("a failed delete throws, keeps the data, and a retry succeeds", async () => {
    const m = memoryStorage({
      [GUEST_STORE_KEY]: JSON.stringify({ schemaVersion: 2, ...v1Payload }),
    });
    const store = createGuestStore(m.storage);
    await store.load();
    m.fail.remove = 1;
    await expect(store.delete()).rejects.toBeInstanceOf(GuestDeleteError);
    expect(m.map.has(GUEST_STORE_KEY)).toBe(true);
    expect(store.isDeleting()).toBe(false);
    await store.delete();
    expect(m.map.has(GUEST_STORE_KEY)).toBe(false);
  });

  it("reports failure when storage says removed but the data is still there", async () => {
    const m = memoryStorage({ [GUEST_STORE_KEY]: "{}" });
    m.fail.keepAfterRemove = true;
    await expect(createGuestStore(m.storage).delete()).rejects.toBeInstanceOf(GuestDeleteError);
  });

  it("removes the recovery copy too, and nothing else", async () => {
    const m = memoryStorage({
      [GUEST_STORE_KEY]: "{bad",
      [GUEST_RECOVERY_KEY]: "{bad",
      "nexora-offline-prefer": "1",
    });
    await createGuestStore(m.storage).delete();
    expect([...m.map.keys()]).toEqual(["nexora-offline-prefer"]);
  });

  it("concurrent delete taps share one delete; saves after it are written again", async () => {
    const m = memoryStorage({ [GUEST_STORE_KEY]: "{}" });
    const store = createGuestStore(m.storage);
    const a = store.delete();
    const b = store.delete();
    expect(a).toBe(b);
    await a;
    expect(m.calls.filter((c) => c === `remove ${GUEST_STORE_KEY}`)).toHaveLength(1);
    expect(await store.save(emptyGuestData())).toBe("saved");
  });

  it("the delete screen waits for the result and offers a retry", async () => {
    const { readFileSync } = await import("node:fs");
    const panels = readFileSync("components/nexora/Panels.tsx", "utf8");
    expect(panels).toContain("n.clearData().then(");
    expect(panels).toContain("Try deleting again");
    const hook = readFileSync("hooks/use-nexora.ts", "utf8");
    expect(hook).toMatch(/async function clearData\(\): Promise<boolean> \{\s*\/\/[^\n]*\n\s*live\.stop\(\);/);
    expect(hook).toContain("await guestStore.delete();");
    expect(hook).not.toContain("AsyncStorage.removeItem");
  });
});

/* ------------------------------------------------------------------ */
/* V6-CAR-01                                                           */
/* ------------------------------------------------------------------ */

/** A long synthetic zig-zag route with `n` vertices around London. */
function longRoute(n: number): Coord[] {
  const out: Coord[] = [];
  for (let i = 0; i < n; i++)
    out.push([-0.5 + (i / n) * 1.0, 51.4 + 0.02 * Math.sin(i / 50) + (i % 2) * 1e-6]);
  return out;
}

describe("bounded route geometry (V6-CAR-01)", () => {
  it("bounds and min/max use loops, safe on 500k vertices", () => {
    const g = longRoute(500_000);
    const b = coordBounds(g)!;
    expect(b.minX).toBeCloseTo(-0.5, 6);
    expect(b.maxX).toBeLessThan(0.5);
    expect(minOf(g.map((c) => c[1]))).toBeCloseTo(b.minY, 9);
    expect(maxOf(g.map((c) => c[1]))).toBeCloseTo(b.maxY, 9);
    expect(coordBounds([])).toBeNull();
  });

  it("simplifies once to a bounded point count within the declared error budget", () => {
    const g = longRoute(200_000);
    const line = simplifyForDisplay(g);
    expect(line.length).toBeLessThanOrEqual(DISPLAY_SIMPLIFY.maxPoints);
    expect(line[0]).toEqual(g[0]);
    expect(line.at(-1)).toEqual(g.at(-1));
    // A small route within budget keeps its shape to toleranceM.
    const small = longRoute(2_000);
    const s = simplifyForDisplay(small, 5, 10_000);
    const mPerDeg = 111_320;
    const k = Math.cos((51.4 * Math.PI) / 180);
    let j = 0;
    for (const p of small) {
      while (j < s.length - 2 && s[j + 1][0] < p[0]) j++;
      const [a, b] = [s[j], s[j + 1]];
      const ax = a[0] * k * mPerDeg, ay = a[1] * mPerDeg;
      const bx = b[0] * k * mPerDeg, by = b[1] * mPerDeg;
      const px = p[0] * k * mPerDeg, py = p[1] * mPerDeg;
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
      const err = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      expect(err).toBeLessThanOrEqual(5.5);
    }
  });

  it("the car overview no longer spreads coordinates into Math.min/max", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/car/car-displays.tsx", "utf8");
    expect(src).not.toMatch(/Math\.(min|max)\(\s*\.\.\./);
    expect(src).toContain("createCarOverviewCache");
    const overview = readFileSync("shared/nexora/car-overview.ts", "utf8");
    expect(overview).toContain("simplifyForDisplay");
    expect(overview).not.toMatch(/Math\.(min|max)\(\s*\.\.\./);
  });

  it("route payloads over the limits are rejected client and server side", () => {
    const step = { instruction: "x", distanceM: 1, durationS: 1, coordinate: [0, 51] };
    expect(routeWithinLimits({ geometry: longRoute(10), steps: [step] })).toBe(true);
    expect(
      routeWithinLimits({ geometry: longRoute(ROUTE_LIMITS.maxVertices + 1), steps: [] }),
    ).toBe(false);
    expect(
      routeWithinLimits({
        geometry: longRoute(10),
        steps: Array(ROUTE_LIMITS.maxSteps + 1).fill(step),
      }),
    ).toBe(false);
    expect(routeWithinLimits({ geometry: [[0, 0], [NaN, 0]], steps: [] })).toBe(false);

    const osrmStep = {
      distance: 1,
      duration: 1,
      maneuver: { location: [0, 51], type: "turn" },
    };
    const reply = (coords: Coord[], steps = 1, legs = 1) => ({
      code: "Ok",
      routes: [
        {
          distance: 1,
          duration: 1,
          geometry: { coordinates: coords },
          legs: Array.from({ length: legs }, () => ({
            steps: Array(steps).fill(osrmStep),
          })),
        },
      ],
    });
    expect(osrmSchema.safeParse(reply(longRoute(100))).success).toBe(true);
    expect(
      osrmSchema.safeParse(reply(longRoute(ROUTE_LIMITS.maxVertices + 1))).success,
    ).toBe(false);
    expect(
      osrmSchema.safeParse(reply(longRoute(100), ROUTE_LIMITS.maxSteps / 2 + 1, 2)).success,
    ).toBe(false);
    expect(
      osrmSchema.safeParse(reply(longRoute(100), 1, ROUTE_LIMITS.maxLegs + 1)).success,
    ).toBe(false);
  });

  it("provider replies are read with a byte limit", async () => {
    const ok = new Response(JSON.stringify({ a: 1 }));
    expect(await readJsonBounded(ok, 100)).toEqual({ a: 1 });
    const declared = new Response("{}", { headers: { "content-length": "5000" } });
    await expect(readJsonBounded(declared, 100)).rejects.toBeInstanceOf(ReplyTooLargeError);
    // No length header: counted while streaming.
    const big = new Response(
      new ReadableStream({
        start(c) {
          for (let i = 0; i < 10; i++) c.enqueue(new TextEncoder().encode("x".repeat(50)));
          c.close();
        },
      }),
    );
    await expect(readJsonBounded(big, 100)).rejects.toBeInstanceOf(ReplyTooLargeError);
  });
});
