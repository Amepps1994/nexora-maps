import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  anchorCell,
  createLatestOnly,
  launchFix,
  MalformedPlacesReply,
  nearbyAnchor,
  nearbyPath,
  nearbyStatusLine,
  parsePlacesReply,
  RECENT_FIX_MS,
  type LaunchLocationApi,
} from "../lib/nexora-controllers";
import { DEMO_PLACES } from "../shared/nexora/fixtures";
import type { Coord } from "../shared/nexora/domain";

// Normalise line endings (V5-QA-02): a Windows checkout with core.autocrlf=true has CRLF sources, and
// the source-shape checks below slice on "\n".
const read = (file: string) =>
  readFileSync(join(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");
const KINGS_CROSS = DEMO_PLACES[0].coordinate;
const MANCHESTER: Coord = [-2.2426, 53.4808];
const NOW = Date.UTC(2026, 10, 28, 10, 42);

const position = (c: Coord, timestamp = NOW, accuracy = 25) => ({
  coords: { longitude: c[0], latitude: c[1], accuracy },
  timestamp,
});

function fakeLocation(
  opts: {
    status?: string;
    canAskAgain?: boolean;
    lastKnown?: Coord | null;
    current?: Coord | null;
  } = {},
) {
  const loc = {
    getForegroundPermissionsAsync: vi.fn(async () => ({
      status: opts.status ?? "granted",
      canAskAgain: opts.canAskAgain ?? true,
    })),
    getLastKnownPositionAsync: vi.fn(async () =>
      opts.lastKnown ? position(opts.lastKnown, NOW - 60_000) : null,
    ),
    getCurrentPositionAsync: vi.fn(async () =>
      opts.current ? position(opts.current) : null,
    ),
    requestForegroundPermissionsAsync: vi.fn(),
  };
  return loc as typeof loc & LaunchLocationApi;
}

describe("nearby anchor rule (V4-POI-08)", () => {
  it("uses the device fix first", () => {
    expect(
      nearbyAnchor({ gps: MANCHESTER, center: KINGS_CROSS, now: NOW }),
    ).toEqual({ coord: MANCHESTER, kind: "fix", label: "your location" });
  });
  it("after a trip ends (no gps), uses the recent last fix", () => {
    const a = nearbyAnchor({
      gps: undefined,
      lastFix: { coord: MANCHESTER, at: NOW - 10 * 60_000 },
      now: NOW,
    });
    expect(a?.kind).toBe("recent-fix");
    expect(a?.coord).toEqual(MANCHESTER);
  });
  it("an old last fix gives way to the visible map centre, with its label", () => {
    const a = nearbyAnchor({
      lastFix: { coord: MANCHESTER, at: NOW - RECENT_FIX_MS - 1 },
      center: [-1.5491, 53.8008],
      centerLabel: "Leeds",
      now: NOW,
    });
    expect(a).toEqual({ coord: [-1.5491, 53.8008], kind: "map", label: "Leeds" });
    expect(
      nearbyAnchor({ center: [-1.5491, 53.8008], now: NOW })?.label,
    ).toBe("the map centre");
  });
  it("with permission denied and no fix or map centre there is no anchor", () => {
    expect(nearbyAnchor({ now: NOW })).toBeNull();
    expect(anchorCell(null)).toBe("none");
  });
  it("ignores invalid coordinates", () => {
    expect(nearbyAnchor({ gps: [500, 500] as Coord, now: NOW })).toBeNull();
  });
  it("the hook no longer falls back to the trip origin", () => {
    const hook = read("hooks/use-nexora.ts");
    expect(hook).not.toMatch(/gps \?\? center \?\? origin\.coordinate/);
    expect(hook).not.toMatch(/setCenter\(\[-0\.116, 51\.515\]\)/);
    expect(hook).toMatch(/locateOnLaunch\(\);/);
  });
});

describe("launch fix (V4-POI-08)", () => {
  it("with permission granted, reads last-known then a fresh fix, without prompting", async () => {
    const loc = fakeLocation({ lastKnown: MANCHESTER, current: MANCHESTER });
    const fixes: [Coord, boolean][] = [];
    const permissions: string[] = [];
    const p = await launchFix(loc, {
      balancedAccuracy: 3,
      onPermission: (x) => permissions.push(x),
      onFix: (fix, fresh) => fixes.push([fix.coord, fresh]),
      now: () => NOW,
    });
    expect(p).toBe("granted");
    expect(permissions).toEqual(["granted"]);
    expect(loc.getLastKnownPositionAsync).toHaveBeenCalledWith({
      maxAge: 5 * 60 * 1000,
    });
    expect(loc.getCurrentPositionAsync).toHaveBeenCalledWith({
      accuracy: 3,
      mayShowUserSettingsDialog: false,
    });
    expect(loc.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
    expect(fixes).toEqual([
      [MANCHESTER, false],
      [MANCHESTER, true],
    ]);
  });
  it("does not ask for a position when permission is not granted", async () => {
    for (const [status, canAskAgain, expected] of [
      ["denied", true, "denied"],
      ["denied", false, "blocked"],
      ["undetermined", true, "undetermined"],
    ] as const) {
      const loc = fakeLocation({ status, canAskAgain, current: MANCHESTER });
      const onFix = vi.fn();
      expect(await launchFix(loc, { balancedAccuracy: 3, onFix })).toBe(expected);
      expect(loc.getLastKnownPositionAsync).not.toHaveBeenCalled();
      expect(loc.getCurrentPositionAsync).not.toHaveBeenCalled();
      expect(onFix).not.toHaveBeenCalled();
    }
  });
  it("a slow GPS times out instead of hanging", async () => {
    vi.useFakeTimers();
    try {
      const loc = fakeLocation();
      loc.getCurrentPositionAsync.mockImplementation(
        () => new Promise(() => {}) as never,
      );
      const onFix = vi.fn();
      const done = launchFix(loc, { balancedAccuracy: 3, onFix, timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await done).toBe("granted");
      expect(onFix).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("a user action (Locate) wins over a late launch fix", async () => {
    const loc = fakeLocation({ current: MANCHESTER });
    let current = true;
    loc.getCurrentPositionAsync.mockImplementation(async () => {
      current = false;
      return position(MANCHESTER);
    });
    const onFix = vi.fn();
    await launchFix(loc, { balancedAccuracy: 3, onFix, isCurrent: () => current });
    expect(onFix).not.toHaveBeenCalled();
  });
  it("cold start with a fix elsewhere: no request uses the King's Cross point", async () => {
    // What the hook does: launch fix -> gps/lastFix -> anchor -> places request.
    const loc = fakeLocation({ lastKnown: MANCHESTER, current: MANCHESTER });
    let gps: Coord | undefined;
    const paths: string[] = [];
    const request = () => {
      const a = nearbyAnchor({ gps, now: NOW });
      if (a) paths.push(nearbyPath("highlights", a.coord));
    };
    request(); // first render, before any fix: nothing is requested
    await launchFix(loc, {
      balancedAccuracy: 3,
      onFix: (fix) => {
        gps = fix.coord;
        request();
      },
      now: () => NOW,
    });
    expect(paths.length).toBeGreaterThan(0);
    const kx = `lat=${KINGS_CROSS[1].toFixed(3)}&lon=${KINGS_CROSS[0].toFixed(3)}`;
    for (const p of paths) {
      expect(p).not.toContain(kx);
      expect(p).toContain("lat=53.481&lon=-2.243");
    }
  });
});

describe("places request and reply", () => {
  it("sends 3-dp coordinates (V4-PRIV-04)", () => {
    expect(nearbyPath("food", [-0.123456, 51.531234])).toBe(
      "/api/nexora/places?category=food&lat=51.531&lon=-0.123",
    );
    expect(read("hooks/use-nexora.ts")).not.toMatch(/places\?category=.*toFixed\(5\)/);
  });
  const place = {
    id: "osm-node-1",
    name: "Tate Modern",
    subtitle: "Museum · Bankside · 300 m",
    coordinate: [-0.0994, 51.5076],
    category: "Culture",
    source: "OpenStreetMap",
  };
  it("keeps the reply's attribution (V4-POI-05)", () => {
    const r = parsePlacesReply(
      { attribution: "© LocationIQ · © OpenStreetMap contributors", places: [place] },
      "© OpenStreetMap contributors",
    );
    expect(r.attribution).toBe("© LocationIQ · © OpenStreetMap contributors");
    expect(r.places).toHaveLength(1);
    expect(
      parsePlacesReply({ places: [] }, "© OpenStreetMap contributors").attribution,
    ).toBe("© OpenStreetMap contributors");
  });
  it("a malformed reply is an error, not an empty list", () => {
    for (const body of [
      null,
      "<html>",
      {},
      { places: "nope" },
      { places: [{ ...place, coordinate: [999, 0] }] },
      { places: [{ ...place, name: undefined }] },
    ])
      expect(() => parsePlacesReply(body, "x")).toThrow(MalformedPlacesReply);
  });
});

describe("nearby status line (V4-POI-06)", () => {
  const at = new Date(2026, 10, 28, 10, 42).getTime();
  it("says when and where the list is from", () => {
    expect(nearbyStatusLine({ state: "ready", at, area: "your location" })).toBe(
      "Updated 10:42 · near your location",
    );
    expect(nearbyStatusLine({ state: "loading", at: null, area: "Leeds" })).toBe(
      "Finding places near Leeds…",
    );
    expect(nearbyStatusLine({ state: "error", at, area: "Leeds" })).toMatch(
      /Couldn't refresh · last updated 10:42/,
    );
    expect(nearbyStatusLine({ state: "error", at: null, area: "Leeds" })).toBe(
      "Couldn't load places near Leeds",
    );
    expect(nearbyStatusLine({ state: "no-location", at: null, area: "" })).toMatch(
      /location button/,
    );
    expect(nearbyStatusLine({ state: "idle", at: null, area: "" })).toBe("");
  });
  it("the hook clears highlights from another cell instead of showing them as current", () => {
    expect(read("hooks/use-nexora.ts")).toMatch(/if \(!sameCell\) setHighlights\(null\)/);
  });
});

describe("cross-panel races (V4-POI-07)", () => {
  it("a late nearby reply after a cancel neither reports nor settles", async () => {
    const nearby = createLatestOnly();
    let release!: (v: string[]) => void;
    const onResult = vi.fn();
    const onSettled = vi.fn();
    const running = nearby.run(
      () => new Promise<string[]>((resolve) => (release = resolve)),
      { onResult, onSettled },
    );
    nearby.cancel(); // choosePlace / calculate / closing the sheet
    release(["Late café"]);
    await running;
    expect(onResult).not.toHaveBeenCalled();
    expect(onSettled).not.toHaveBeenCalled();
  });
  it("the hook cancels nearby on choosePlace and calculate, and nearby owns its own spinner", () => {
    const hook = read("hooks/use-nexora.ts");
    const body = (name: string) => {
      const start = hook.indexOf(`function ${name}(`);
      return hook.slice(start, hook.indexOf("\n  }\n", start));
    };
    expect(body("choosePlace")).toMatch(/cancelNearby\(\)/);
    expect(body("calculate")).toMatch(/cancelNearby\(\)/);
    expect(body("browse")).toMatch(/onSettled: \(\) => setNearbyBusy\(false\)/);
    expect(body("browse")).not.toMatch(/setBusy\(/);
    expect(hook).toMatch(/if \(panel !== "search"\) cancelNearby\(\)/);
  });
});
