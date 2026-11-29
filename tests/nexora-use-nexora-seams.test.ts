/**
 * V6-QA-01: the real useNexora hook (hooks/use-nexora.ts), its guest store and its car
 * guidance publisher, with the real car map screen (lib/car/car-displays.tsx CarMapScreen)
 * subscribed, under the small hooks runtime in tests/support/mini-react.ts. Only the device
 * edges are faked: AsyncStorage (in memory, with injectable failures), expo-location (a
 * scripted GPS), speech/keep-awake, and fetch (a scripted API server).
 *
 * The older suites check these behaviours on the pure helpers (nexora-v6-session-data,
 * nexora-car-overview, nexora-map-bridge). These go through the hook's own actions and
 * effects, so the wiring between them is what is tested:
 * - saved-place capacity 499/500/501, duplicates, delete, loading an older over-limit record,
 *   recovery copies and failed writes (POSTV6-DATA-01, V6-DATA-01, V6-DELETE-01);
 * - route A then route B with the same id, point count and endpoints but a different middle,
 *   and GPS updates on an unchanged route, as the car screen sees them (POSTV6-CAR-01);
 * - one-time zoom commands are cleared once sent, so a remounted map has nothing to replay
 *   (V6-MAP-02).
 * Not covered: native rendering, real GPS, Android Auto / CarPlay hosts (device plan).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findAll, mount, type Root } from "./support/mini-react";
import type { Coord, Place, Route } from "../shared/nexora/domain";
// vi.mock calls below are hoisted above these imports by vitest.
import { useNexora } from "../hooks/use-nexora";
import { CarMapScreen } from "../lib/car/car-displays";
import { resetCarGuidanceBus } from "../lib/car/guidance-bus";
import {
  GUEST_LIMITS,
  GUEST_RECOVERY_KEY,
  GUEST_STORE_KEY,
  serialiseGuestData,
} from "../lib/guest-store";
import { DEMO_PLACES } from "../shared/nexora/fixtures";

const device = vi.hoisted(() => {
  const store = new Map<string, string>();
  const fail = { setItem: false, removeItem: false };
  const writes: string[] = [];
  let watcher: ((l: unknown) => void) | null = null;
  let here: [number, number] = [-0.124, 51.53];
  const location = (c: [number, number], timestamp = Date.now()) => ({
    coords: { longitude: c[0], latitude: c[1], accuracy: 5, speed: 10, heading: 90, altitude: 0 },
    timestamp,
  });
  return {
    store,
    fail,
    writes,
    setHere(c: [number, number]) {
      here = c;
    },
    /** One GPS fix on the running watch. */
    fix(c: [number, number], timestamp?: number) {
      here = c;
      watcher?.(location(c, timestamp));
    },
    storage: {
      getItem: async (k: string) => store.get(k) ?? null,
      setItem: async (k: string, v: string) => {
        if (fail.setItem) throw new Error("disk full");
        writes.push(k);
        store.set(k, v);
      },
      removeItem: async (k: string) => {
        if (fail.removeItem) throw new Error("io error");
        store.delete(k);
      },
    },
    location: {
      Accuracy: { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 },
      getForegroundPermissionsAsync: async () => ({ status: "granted", granted: true, canAskAgain: true }),
      requestForegroundPermissionsAsync: async () => ({ status: "granted", granted: true, canAskAgain: true }),
      hasServicesEnabledAsync: async () => true,
      getLastKnownPositionAsync: async () => location(here),
      getCurrentPositionAsync: async () => location(here),
      watchPositionAsync: async (_o: unknown, cb: (l: unknown) => void) => {
        watcher = cb;
        return {
          remove: () => {
            if (watcher === cb) watcher = null;
          },
        };
      },
    },
    reset() {
      store.clear();
      writes.length = 0;
      fail.setItem = false;
      fail.removeItem = false;
      watcher = null;
      here = [-0.124, 51.53];
    },
  };
});

const simplify = vi.hoisted(() => ({ calls: 0 }));

vi.mock("react", async () => await import("./support/mini-react"));
vi.mock("react/jsx-runtime", async () => await import("./support/mini-react"));
vi.mock("react/jsx-dev-runtime", async () => await import("./support/mini-react"));
vi.mock("react-native", () => ({
  Platform: { OS: "android", select: (o: Record<string, unknown>) => o.android ?? o.default },
  StyleSheet: { create: <T,>(s: T) => s },
  View: "View",
  Text: "Text",
  AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
  Linking: { openSettings: async () => {}, openURL: async () => {} },
}));
vi.mock("react-native-svg", () => ({ default: "Svg", Polyline: "Polyline", Circle: "Circle" }));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "1.5.1", extra: { commit: "9fe36ca" } } },
}));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: device.storage }));
vi.mock("expo-location", () => device.location);
vi.mock("expo-speech", () => ({ speak: () => {}, stop: async () => {} }));
vi.mock("expo-keep-awake", () => ({
  activateKeepAwakeAsync: async () => {},
  deactivateKeepAwake: async () => {},
}));
vi.mock("expo-file-system", () => ({}));
vi.mock("@/constants/oauth", () => ({ getApiBaseUrl: () => "https://api.test" }));
// No offline packs on this device: the hook's offline search stays empty.
vi.mock("@/lib/offline-pack", () => ({
  offlineSupported: false,
  readInstalled: () => null,
  removePack: () => {},
  downloadShell: async () => {},
  downloadPack: async () => {},
  loadOfflineMapHtml: async () => null,
  loadSearchIndex: async () => null,
  openTileReader: () => null,
}));
// Count the car overview's simplification work (car-overview.ts imports it relatively).
vi.mock("../shared/nexora/route-limits", async () => {
  const real = await vi.importActual<typeof import("../shared/nexora/route-limits")>(
    "../shared/nexora/route-limits",
  );
  return {
    ...real,
    simplifyForDisplay: (...args: Parameters<typeof real.simplifyForDisplay>) => {
      simplify.calls++;
      return real.simplifyForDisplay(...args);
    },
  };
});
// The app's "@/" alias is not set up for vitest (other suites mock modules by path); these
// load the real modules.
vi.mock("@/components/nexora/screen-logic", () => vi.importActual("../components/nexora/screen-logic"));
vi.mock("@/hooks/use-live-guidance", () => vi.importActual("../hooks/use-live-guidance"));
vi.mock("@/hooks/use-offline-regions", () => vi.importActual("../hooks/use-offline-regions"));
vi.mock("@/lib/car/guidance-bus", () => vi.importActual("../lib/car/guidance-bus"));
vi.mock("@/lib/dev-tools", () => vi.importActual("../lib/dev-tools"));
vi.mock("@/lib/guest-store", () => vi.importActual("../lib/guest-store"));
vi.mock("@/lib/live-watch-options", () => vi.importActual("../lib/live-watch-options"));
vi.mock("@/lib/nexora-api", () => vi.importActual("../lib/nexora-api"));
vi.mock("@/lib/nexora-api-core", () => vi.importActual("../lib/nexora-api-core"));
vi.mock("@/lib/nexora-controllers", () => vi.importActual("../lib/nexora-controllers"));
vi.mock("@/lib/places-credit", () => vi.importActual("../lib/places-credit"));
vi.mock("@/shared/nexora/car-guidance", () => vi.importActual("../shared/nexora/car-guidance"));
vi.mock("@/shared/nexora/car-overview", () => vi.importActual("../shared/nexora/car-overview"));
vi.mock("@/shared/nexora/domain", () => vi.importActual("../shared/nexora/domain"));
vi.mock("@/shared/nexora/fixtures", () => vi.importActual("../shared/nexora/fixtures"));
vi.mock("@/shared/nexora/guidance", () => vi.importActual("../shared/nexora/guidance"));
vi.mock("@/shared/nexora/itinerary", () => vi.importActual("../shared/nexora/itinerary"));
vi.mock("@/shared/nexora/map-bridge", () => vi.importActual("../shared/nexora/map-bridge"));
vi.mock("@/shared/nexora/map-view", () => vi.importActual("../shared/nexora/map-view"));
vi.mock("@/shared/nexora/offline", () => vi.importActual("../shared/nexora/offline"));
vi.mock("@/shared/nexora/places", () => vi.importActual("../shared/nexora/places"));
vi.mock("@/shared/nexora/reroute", () => vi.importActual("../shared/nexora/reroute"));
vi.mock("@/shared/nexora/route-limits", () => import("../shared/nexora/route-limits"));
vi.mock("@/shared/nexora/session", () => vi.importActual("../shared/nexora/session"));
vi.mock("@/shared/nexora/status", () => vi.importActual("../shared/nexora/status"));


type App = ReturnType<typeof useNexora>;

// ---- scripted API server ----
const routeReplies: Route[][] = [];
function api(url: string): { status: number; body: unknown } {
  const path = new URL(url).pathname;
  if (path === "/api/health") return { status: 200, body: { ok: true } };
  if (path === "/api/nexora/capabilities")
    return { status: 200, body: { geocoder: false, routing: ["driving"] } };
  if (path === "/api/nexora/routes") return { status: 200, body: { routes: routeReplies.shift() ?? [] } };
  if (path === "/api/nexora/traffic") return { status: 503, body: { status: "disabled" } };
  if (path === "/api/nexora/places") return { status: 200, body: { places: [], attribution: null } };
  return { status: 404, body: { error: "Not found." } };
}

function place(i: number): Place {
  return {
    id: `p${i}`,
    name: `Place ${i}`,
    subtitle: "London",
    category: "landmark",
    coordinate: [-0.12 + (i % 100) * 1e-4, 51.5 + Math.floor(i / 100) * 1e-4],
    source: "test",
  };
}
const places = (n: number) => Array.from({ length: n }, (_, i) => place(i));

/** Seed the device's guest record as an earlier session of this app left it. */
function seed(saved: Place[], raw?: string) {
  device.store.set(
    GUEST_STORE_KEY,
    raw ??
      serialiseGuestData({
        prefs: { onboardingSeen: true },
        saved,
        trips: [],
        reports: [],
        home: null,
        work: null,
      } as never),
  );
}
const stored = () => {
  const raw = device.store.get(GUEST_STORE_KEY);
  return raw ? (JSON.parse(raw) as { saved: Place[] }) : null;
};

const roots: Root<unknown, unknown>[] = [];
async function launch() {
  const root = mount(() => useNexora(), undefined);
  roots.push(root as Root<unknown, unknown>);
  await vi.waitFor(() => expect(root.output.hydrated).toBe(true));
  await root.settle();
  return {
    root,
    get app(): App {
      return root.output;
    },
    act<T>(fn: (app: App) => T): T {
      return root.act(() => fn(root.output));
    },
  };
}

beforeEach(() => {
  device.reset();
  routeReplies.length = 0;
  simplify.calls = 0;
  resetCarGuidanceBus();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const { status, body } = api(typeof input === "string" ? input : input.toString());
      return new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
});
afterEach(() => {
  while (roots.length) roots.pop()!.unmount();
  vi.unstubAllGlobals();
});

describe("useNexora saved places at the capacity boundary (POSTV6-DATA-01)", () => {
  it("499 saved: saving one more is stored, reaching exactly 500", async () => {
    seed(places(499));
    const m = await launch();
    expect(m.app.saved).toHaveLength(499);
    m.act((a) => a.savePlace(place(9_000)));
    expect(m.app.toast).toBe("Saved on this device.");
    await vi.waitFor(() => expect(stored()?.saved).toHaveLength(500));
    expect(m.app.saved).toHaveLength(GUEST_LIMITS.saved);
  });

  it("500 saved: a new place is refused with a message; nothing is written", async () => {
    seed(places(500));
    const m = await launch();
    device.writes.length = 0;
    m.act((a) => a.savePlace(place(9_000)));
    expect(m.app.toast).toBe(
      `Saved places are full (500). Remove one to save ${place(9_000).name}.`,
    );
    await m.root.settle();
    expect(m.app.saved).toHaveLength(500);
    expect(m.app.saved.some((p) => p.id === "p9000")).toBe(false);
    expect(device.writes).toEqual([]);
    expect(stored()?.saved).toHaveLength(500);
  });

  it("at 500, saving a place already saved removes it (no duplicate), freeing one slot", async () => {
    seed(places(500));
    const m = await launch();
    m.act((a) => a.savePlace(place(7)));
    expect(m.app.toast).toBe("Removed from saved places.");
    await vi.waitFor(() => expect(stored()?.saved).toHaveLength(499));
    m.act((a) => a.savePlace(place(9_000)));
    await vi.waitFor(() => expect(stored()?.saved).toHaveLength(500));
    expect(new Set(m.app.saved.map((p) => p.id)).size).toBe(500);
  });

  it("an older app's 501-place record loads 500, keeps the full original as recovery, and saves 500", async () => {
    const original = serialiseGuestData({
      prefs: { onboardingSeen: true },
      saved: places(501),
      trips: [],
      reports: [],
      home: null,
      work: null,
    } as never);
    seed([], original);
    const m = await launch();
    expect(m.app.saved).toHaveLength(500);
    expect(device.store.get(GUEST_RECOVERY_KEY)).toBe(original);
    expect(m.app.toast).toMatch(/could not be read\. A copy was kept/);
    // The next save writes what the app shows: 500, never 501.
    m.act((a) => a.setPrefs((p) => ({ ...p, metric: !p.metric })));
    await vi.waitFor(() => expect(stored()?.saved).toHaveLength(500));
    expect(device.store.get(GUEST_RECOVERY_KEY)).toBe(original);
    m.act((a) => a.savePlace(place(9_000)));
    expect(m.app.toast).toMatch(/Saved places are full/);
  });

  it("unreadable data is kept as recovery and is not overwritten by the next save", async () => {
    seed([], "{not json");
    const m = await launch();
    expect(device.store.get(GUEST_RECOVERY_KEY)).toBe("{not json");
    m.act((a) => a.savePlace(place(1)));
    await vi.waitFor(() => expect(stored()?.saved).toHaveLength(1));
    expect(device.store.get(GUEST_RECOVERY_KEY)).toBe("{not json");
  });

  it("a failed write says so and keeps the previous copy; the next change is written", async () => {
    seed(places(10));
    const m = await launch();
    device.fail.setItem = true;
    m.act((a) => a.savePlace(place(9_000)));
    await vi.waitFor(() => expect(m.app.toast).toBe("Local changes could not be saved."));
    expect(stored()?.saved).toHaveLength(10);
    device.fail.setItem = false;
    m.act((a) => a.savePlace(place(9_001)));
    await vi.waitFor(() => expect(stored()?.saved).toHaveLength(12));
  });

  it("delete: a failed delete resets nothing and says so; a retry deletes, then a full list saves again", async () => {
    seed(places(500));
    const m = await launch();
    device.fail.removeItem = true;
    let ok: boolean | undefined;
    await m.act((a) => a.clearData()).then((r) => (ok = r));
    await m.root.settle();
    expect(ok).toBe(false);
    expect(m.app.saved).toHaveLength(500);
    expect(m.app.toast).toMatch(/could not be deleted\. Nothing was reset/);
    expect(stored()?.saved).toHaveLength(500);

    device.fail.removeItem = false;
    await m.act((a) => a.clearData()).then((r) => (ok = r));
    await m.root.settle();
    expect(ok).toBe(true);
    expect(m.app.saved).toEqual([]);
    // The reset itself may be saved (an empty record); it is never the old list.
    expect(stored()?.saved ?? []).toEqual([]);

    for (const p of places(500)) m.act((a) => a.savePlace(p));
    expect(m.app.saved).toHaveLength(500);
    await vi.waitFor(() => expect(stored()?.saved).toHaveLength(500));
    m.act((a) => a.savePlace(place(9_000)));
    expect(m.app.toast).toMatch(/Saved places are full/);
  });

  it("the export carries exactly what is saved", async () => {
    seed(places(500));
    const m = await launch();
    // The export text is built only while the export sheet is open.
    expect(m.app.exportData).toBe("");
    m.act((a) => a.setPanel("export"));
    const exported = JSON.parse(m.app.exportData);
    expect(exported.data?.saved ?? exported.saved).toHaveLength(500);
  });
});

// ---- car screen seam ----
const start = DEMO_PLACES[0].coordinate as [number, number];
const end: [number, number] = [start[0] + 0.006, start[1] - 0.0054];
function route(middle: [number, number][], id = "osrm-0"): Route {
  const geometry: Coord[] = [start, ...middle, end];
  return {
    id,
    label: "Fastest",
    mode: "driving",
    geometry,
    distanceM: 900,
    durationS: 180,
    steps: [
      { instruction: "Head east", distanceM: 450, durationS: 90, coordinate: start, type: "depart" },
      { instruction: "Arrive", distanceM: 450, durationS: 90, coordinate: end, type: "arrive" },
    ],
    source: "OSRM",
    generatedAt: "2026-11-29T00:00:00Z",
    demo: false,
    reliability: null,
    costGBP: null,
    complexity: null,
    feasible: true,
  } as unknown as Route;
}
// A and B: same provider id, same point count, same endpoints, different middle.
const A = route([
  [start[0] + 0.002, start[1]],
  [start[0] + 0.004, start[1] - 0.003],
]);
const B = route([
  [start[0], start[1] - 0.003],
  [start[0] + 0.003, start[1] - 0.0054],
]);

function carScreen() {
  const root = mount(CarMapScreen, {});
  roots.push(root as Root<unknown, unknown>);
  const layout = findAll(root.output, (e) => e.type === "View")[0];
  root.act(() =>
    (layout.props.onLayout as (e: unknown) => void)({
      nativeEvent: { layout: { width: 800, height: 480, x: 0, y: 0 } },
    }),
  );
  return {
    root,
    points: () =>
      (findAll(root.output, (e) => e.type === "Polyline")[0]?.props.points as string) ?? "",
  };
}

async function planAndStart(m: Awaited<ReturnType<typeof launch>>, reply: Route) {
  routeReplies.push([reply]);
  m.act((a) => a.setDestination({ ...DEMO_PLACES[1], coordinate: end } as Place));
  await m.act((a) => a.calculate());
  await vi.waitFor(() => expect(m.app.state).toBe("preview"));
  expect(m.app.route?.id).toBe(reply.id);
  device.setHere(start);
  await m.act((a) => a.start("live"));
  await vi.waitFor(() => expect(m.app.state).toBe("navigating"));
}

describe("useNexora -> guidance bus -> car map screen (POSTV6-CAR-01)", () => {
  it("a new trip on route B after route A (same id, count, endpoints) redraws the car overview", async () => {
    const m = await launch();
    const car = carScreen();
    await planAndStart(m, A);
    await vi.waitFor(() => expect(car.points()).not.toBe(""));
    const drawnA = car.points();
    const callsA = simplify.calls;

    m.act((a) => a.end());
    await m.root.settle();
    m.act((a) => a.reset());
    await m.root.settle();
    await planAndStart(m, B);
    await vi.waitFor(() => expect(car.points()).not.toBe(drawnA));
    expect(car.points()).not.toBe("");
    expect(simplify.calls).toBeGreaterThan(callsA);
  });

  it("GPS updates on the unchanged route move the dot without re-simplifying the line", async () => {
    const m = await launch();
    const car = carScreen();
    await planAndStart(m, A);
    await vi.waitFor(() => expect(car.points()).not.toBe(""));
    const line = car.points();
    const calls = simplify.calls;
    const dots: string[] = [];
    for (let i = 1; i <= 20; i++) {
      const f = i / 40;
      device.fix([start[0] + 0.002 * f * 2, start[1]]);
      await m.root.settle();
      await car.root.settle();
      const dot = findAll(car.root.output, (e) => e.type === "Circle")[0];
      if (dot) dots.push(`${dot.props.cx},${dot.props.cy}`);
    }
    expect(new Set(dots).size).toBeGreaterThan(1);
    expect(car.points()).toBe(line);
    expect(simplify.calls).toBe(calls);
  });
});

describe("useNexora live reroute -> car map screen (POSTV6-CAR-01)", () => {
  it("a reroute to a route with the same id, count and endpoints but a new middle redraws the car overview", async () => {
    const m = await launch();
    const car = carScreen();
    // B is the reroute: it must be what the server answers to the reroute request.
    await planAndStart(m, A);
    routeReplies.push([{ ...B, durationS: 60 }]);
    await vi.waitFor(() => expect(car.points()).not.toBe(""));
    const drawnA = car.points();
    const t0 = Date.now();
    // On A's first segment, then about 100 m south of it, driving east at ~10 m/s.
    const metresLng = 1 / (111_320 * Math.cos((start[1] * Math.PI) / 180));
    for (let i = 0; i < 2; i++) {
      device.fix([start[0] + i * 10 * metresLng, start[1]], t0 + i * 1000);
      await m.root.settle();
    }
    for (let i = 2; i < 10 && m.app.route?.geometry[1][0] === A.geometry[1][0]; i++) {
      device.fix([start[0] + i * 10 * metresLng, start[1] - 0.0009], t0 + i * 1000);
      await m.root.settle();
      await new Promise((r) => setTimeout(r, 5));
    }
    await vi.waitFor(() => expect(m.app.route?.geometry).toEqual(B.geometry));
    // Same id, point count and endpoints as A: only the content revision tells them apart.
    expect(m.app.route?.id).toBe(A.id);
    await vi.waitFor(() => expect(car.points()).not.toBe(drawnA));
    expect(car.points()).not.toBe("");
  });
});

describe("useNexora one-time map commands (V6-MAP-02)", () => {
  it("each zoom tap is a new command; once the map reports it sent, it is cleared for any later map", async () => {
    const m = await launch();
    m.act((a) => a.zoom("zoomIn"));
    const first = m.app.mapCommand;
    expect(first).toMatchObject({ action: "zoomIn" });
    m.act((a) => a.zoom("zoomIn"));
    const second = m.app.mapCommand!;
    expect(second.id).toBeGreaterThan(first!.id);

    // An acknowledgement of the older tap must not clear the newer one.
    m.act((a) => a.mapCommandSent(first!.id));
    expect(m.app.mapCommand).toEqual(second);
    m.act((a) => a.mapCommandSent(second.id));
    expect(m.app.mapCommand).toBeNull();

    // Other state changes never bring it back (what a remounted JourneyMap would read).
    m.act((a) => a.setPrefs((p) => ({ ...p, dark: !p.dark })));
    await m.root.settle();
    expect(m.app.mapCommand).toBeNull();
  });
});
