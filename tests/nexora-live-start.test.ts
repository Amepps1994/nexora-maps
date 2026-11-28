import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  devToolsEnabled,
  guidanceStartChoices,
  liveStartMessage,
} from "../components/nexora/screen-logic";
import { liveWatchAttempts } from "../lib/live-watch-options";
import {
  freshFix,
  START_NEAR_M,
  startCheck,
  type DeviceFix,
} from "../lib/nexora-controllers";
import { DEMO_PLACES } from "../shared/nexora/fixtures";
import type { Coord } from "../shared/nexora/domain";

const read = (file: string) => readFileSync(join(__dirname, "..", file), "utf8");

describe("developer tools flag", () => {
  it("is on in development builds", () => {
    expect(devToolsEnabled(true)).toBe(true);
    expect(devToolsEnabled(true, "0")).toBe(true);
  });
  it("is off in release builds unless the env flag is 1", () => {
    expect(devToolsEnabled(false)).toBe(false);
    expect(devToolsEnabled(false, "")).toBe(false);
    expect(devToolsEnabled(false, "true")).toBe(false);
    expect(devToolsEnabled(false, "1")).toBe(true);
  });
});

describe("start choices", () => {
  it("release builds only offer live GPS for a provider route", () => {
    expect(guidanceStartChoices({ demo: false }, false)).toEqual({
      live: true,
      simulation: false,
    });
  });
  it("a sample route cannot be followed with GPS", () => {
    expect(guidanceStartChoices({ demo: true }, false)).toEqual({
      live: false,
      simulation: false,
    });
    expect(guidanceStartChoices({ demo: true }, true).simulation).toBe(true);
  });
  it("developer builds also offer simulation", () => {
    expect(guidanceStartChoices({ demo: false }, true)).toEqual({
      live: true,
      simulation: true,
    });
  });
  it("offers nothing without a route", () => {
    expect(guidanceStartChoices(null, true)).toEqual({
      live: false,
      simulation: false,
    });
  });
});

describe("live start messages", () => {
  it("only blames permission when permission was actually refused", () => {
    expect(liveStartMessage("error")).not.toMatch(/permission/i);
    expect(liveStartMessage("services-off")).toMatch(/location services/i);
    expect(liveStartMessage("denied")).toMatch(/location access/i);
    expect(liveStartMessage("blocked")).toMatch(/settings/i);
    expect(liveStartMessage("ok")).toBe("");
  });
});

describe("live watch attempts (Location Accuracy 'No thanks')", () => {
  const attempts = liveWatchAttempts({ best: 6, high: 4 });
  it("first asks for the best accuracy, which may show the Google dialog", () => {
    expect(attempts[0].accuracy).toBe(6);
    expect(attempts[0].mayShowUserSettingsDialog).toBeUndefined();
  });
  it("then falls back to GPS accuracy without the dialog", () => {
    expect(attempts).toHaveLength(2);
    expect(attempts[1].accuracy).toBe(4);
    expect(attempts[1].mayShowUserSettingsDialog).toBe(false);
    expect(attempts[1].timeInterval).toBe(attempts[0].timeInterval);
  });
});

describe("release copy", () => {
  const app = read("components/nexora/NexoraApp.tsx");
  const panels = read("components/nexora/Panels.tsx");
  it("no longer shows the unverified or development-build banners", () => {
    for (const src of [app, panels]) {
      expect(src).not.toMatch(/UNVERIFIED FOR ROAD USE/);
      expect(src).not.toMatch(/unverified for road use/i);
      expect(src).not.toMatch(/development build offers simulated/);
    }
  });
  it("hides the test event buttons behind the developer flag", () => {
    expect(app).toMatch(/n\.guidanceSource !== "live" && DEV_TOOLS/);
  });
  it("starts live guidance by default", () => {
    expect(read("hooks/use-nexora.ts")).toMatch(
      /async function start\(\s*source: "simulation" \| "live" = "live",/,
    );
  });
});

describe("start check: route from your location (V4-NAV-01)", () => {
  const KINGS_CROSS = DEMO_PLACES[0].coordinate;
  const MANCHESTER: Coord = [-2.2426, 53.4808];
  const fix = (coord: Coord, accuracyM = 10): DeviceFix => ({
    coord,
    at: Date.now(),
    accuracyM,
  });
  it("offers to re-plan when the route starts far away (the demo origin)", () => {
    const r = startCheck(fix(MANCHESTER), KINGS_CROSS);
    expect(r.near).toBe(false);
    if (!r.near) expect(r.distanceM).toBeGreaterThan(250_000);
  });
  it("starts normally within ~200 m of the route start", () => {
    // ~150 m north of King's Cross
    expect(startCheck(fix([KINGS_CROSS[0], KINGS_CROSS[1] + 0.00135]), KINGS_CROSS).near).toBe(true);
    expect(START_NEAR_M).toBe(200);
  });
  it("allows for a rough fix, up to a cap", () => {
    const at350m: Coord = [KINGS_CROSS[0], KINGS_CROSS[1] + 0.00315];
    expect(startCheck(fix(at350m, 10), KINGS_CROSS).near).toBe(false);
    expect(startCheck(fix(at350m, 200), KINGS_CROSS).near).toBe(true);
    const at2km: Coord = [KINGS_CROSS[0], KINGS_CROSS[1] + 0.018];
    expect(startCheck(fix(at2km, 5000), KINGS_CROSS).near).toBe(false);
  });
  it("cannot tell without a fix or a route, so it does not block Start", () => {
    expect(startCheck(null, KINGS_CROSS).near).toBe(true);
    expect(startCheck(fix(MANCHESTER), undefined).near).toBe(true);
  });
  it("uses a fresh known fix without asking the OS again", async () => {
    const loc = {
      getLastKnownPositionAsync: vi.fn(async () => null),
      getCurrentPositionAsync: vi.fn(async () => null),
    };
    const known = fix(MANCHESTER);
    expect(await freshFix(loc, known, { balancedAccuracy: 3 })).toBe(known);
    expect(loc.getLastKnownPositionAsync).not.toHaveBeenCalled();
  });
  it("otherwise asks for one fix without the Location Accuracy dialog", async () => {
    const loc = {
      getLastKnownPositionAsync: vi.fn(async () => null),
      getCurrentPositionAsync: vi.fn(async () => ({
        coords: { longitude: MANCHESTER[0], latitude: MANCHESTER[1], accuracy: 12 },
        timestamp: 1,
      })),
    };
    const stale = { ...fix(KINGS_CROSS), at: Date.now() - 10 * 60_000 };
    const got = await freshFix(loc, stale, { balancedAccuracy: 3 });
    expect(got?.coord).toEqual(MANCHESTER);
    expect(loc.getCurrentPositionAsync).toHaveBeenCalledWith({
      accuracy: 3,
      mayShowUserSettingsDialog: false,
    });
  });
  it("the hook checks before guidance starts and offers both choices", () => {
    const hook = read("hooks/use-nexora.ts");
    expect(hook).toMatch(/startCheck\(fix, route\.geometry\[0\]\)/);
    expect(hook).toMatch(/function routeFromHere\(\)/);
    const panels = read("components/nexora/Panels.tsx");
    expect(panels).toMatch(/Route from your location/);
    expect(panels).toMatch(/Start anyway/);
  });
});

describe("road-use notice at Start (V4-REL-01)", () => {
  it("shows a one-line not-yet-validated notice with the Start button", () => {
    const panels = read("components/nexora/Panels.tsx");
    expect(panels).toMatch(
      /Not yet validated for road use: use as a passenger, or check it only when stopped\./,
    );
  });
});

describe("UX-002 copy in Panels", () => {
  it("does not call live trips simulated", () => {
    const panels = read("components/nexora/Panels.tsx");
    expect(panels).not.toMatch(/Keep simulated trip history/);
    expect(panels).toMatch(/Keep trip history/);
    expect(panels).not.toMatch(/Pause simulated playback/);
  });
});

describe("release provenance in the app (V4-REL-04 follow-up)", () => {
  it("shows the build commit from app.config.ts extra.commit", () => {
    expect(read("components/nexora/Panels.tsx")).toMatch(
      /Constants\.expoConfig\?\.extra\?\.commit/,
    );
  });
});
