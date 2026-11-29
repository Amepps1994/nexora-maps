/**
 * POSTV6-MAP-01: "Retry map" with "Use offline map" on and the same installed pack must really
 * reload the page. Before the fix the offline page key (JourneyMap `mode`) was region + pack
 * instance only, so Retry's `attempt` bump left the key, the WebView and its load timers as they
 * were and nothing reloaded.
 *
 * There is no React Native renderer in this repo's toolchain, so `mountedMap` below replays
 * JourneyMap's page lifecycle step for step with the real pieces it uses: mapPageKey (the key),
 * createMapBridge (page identity + one-time commands) and mapLoadTimers (the load timers), with
 * the same reset-on-new-key and timer-effect rules. The source checks at the end tie those
 * rules to components/nexora/JourneyMap.tsx. The actual Android WebView check is DEVICE_TEST_PLAN
 * work and is still to be run on a build.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSentCommand,
  createMapBridge,
  mapPageKey,
  packInstanceId,
  type MapCommand,
} from "../shared/nexora/map-bridge";
import { mapLoadTimers } from "../lib/nexora-api-core";

type Pack = { regionId: string; html: string; read: () => string };
const newPack = (html = "<shell>"): Pack => ({ regionId: "london", html, read: () => "" });

/**
 * JourneyMap's lifecycle without React: render() derives the page key like the component, a new
 * key resets ready / failed / waiting (the seenMode block), remounts the page (the WebView `key`)
 * and the timer effect (deps include mode and ready) restarts the bounded load timers.
 */
function mountedMap(opts: { pack: Pack | null; preferOffline: boolean; view?: "2d" | "3d" }) {
  const bridge = createMapBridge();
  let pack = opts.pack;
  let preferOffline = opts.preferOffline;
  let view = opts.view ?? "2d";
  let dark = false;
  let attempt = 0;
  let fellBack = false;
  let ready = false;
  let failed = false;
  let waiting = false;
  let mode = "";
  let mounts = 0;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let timerKey = "";
  let seq = 0;
  let command: MapCommand | null = null;
  const posted: { command?: string }[] = [];
  const pins: [number, number][] = [];

  function render() {
    const useOffline = Boolean(pack && (preferOffline || fellBack));
    const engine = !useOffline && view === "3d" ? "vector" : "raster";
    const next = mapPageKey({
      offline: useOffline,
      regionId: pack?.regionId,
      packId: pack ? packInstanceId(pack) : 0,
      view: useOffline ? "2d" : view,
      engine,
      attempt,
    });
    if (next !== mode) {
      mode = next;
      mounts++;
      ready = false;
      failed = false;
      waiting = false;
      bridge.setPage(mode);
    }
    if (failed && pack && !useOffline && !fellBack) {
      fellBack = true;
      return render();
    }
    // The load-timer effect: re-run when mode or ready changes; nothing while ready.
    const key = `${mode}|${ready}`;
    if (key !== timerKey) {
      timerKey = key;
      timers.forEach(clearTimeout);
      timers = [];
      if (!ready) {
        const t = mapLoadTimers({ offlinePack: Boolean(pack), usingOffline: useOffline });
        if (t.wakingAfterMs !== null)
          timers.push(
            setTimeout(() => {
              waiting = true;
              render();
            }, t.wakingAfterMs),
          );
        timers.push(
          setTimeout(() => {
            failed = true;
            render();
          }, t.failAfterMs),
        );
      }
    }
    if (ready) {
      const { payload, sent } = bridge.update({ dark, command });
      posted.push(payload);
      if (sent !== null) command = clearSentCommand(command, sent);
    }
  }
  render();
  return {
    /** A message the page with key `page` posts (onMessage passes its own key). */
    message(page: string, raw: unknown) {
      const m = bridge.accept(raw, page);
      if (!m) return false;
      if (m.type === "ready") {
        ready = true;
        failed = false;
        waiting = false;
      }
      if (m.type === "pin") pins.push(m.coordinate);
      render();
      return true;
    },
    retry() {
      ready = false;
      failed = false;
      waiting = false;
      fellBack = false;
      attempt++;
      render();
    },
    tap(action: MapCommand["action"]) {
      command = { id: ++seq, action };
      render();
    },
    set(next: { pack?: Pack | null; preferOffline?: boolean; view?: "2d" | "3d"; dark?: boolean }) {
      if ("pack" in next) pack = next.pack ?? null;
      if (next.preferOffline !== undefined) preferOffline = next.preferOffline;
      if (next.view) view = next.view;
      if (next.dark !== undefined) dark = next.dark;
      render();
    },
    get state() {
      return { mode, mounts, ready, failed, waiting, pendingTimers: timers.length };
    },
    posted,
    pins,
  };
}
const zooms = (p: { command?: string }[]) => p.filter((x) => x.command).length;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("mapPageKey", () => {
  it("includes the Retry attempt for the offline pack as well as online", () => {
    const base = { regionId: "london", packId: 7, view: "2d", engine: "raster" };
    expect(mapPageKey({ ...base, offline: true, attempt: 0 })).not.toBe(
      mapPageKey({ ...base, offline: true, attempt: 1 }),
    );
    expect(mapPageKey({ ...base, offline: false, attempt: 0 })).not.toBe(
      mapPageKey({ ...base, offline: false, attempt: 1 }),
    );
    // Same inputs, same page: normal re-renders do not remount.
    expect(mapPageKey({ ...base, offline: true, attempt: 2 })).toBe(
      mapPageKey({ ...base, offline: true, attempt: 2 }),
    );
    // A new pack instance is still a new page; offline and online never share a key.
    expect(mapPageKey({ ...base, offline: true, attempt: 0 })).not.toBe(
      mapPageKey({ ...base, packId: 8, offline: true, attempt: 0 }),
    );
    expect(mapPageKey({ ...base, offline: true, attempt: 0 })).not.toBe(
      mapPageKey({ ...base, offline: false, attempt: 0 }),
    );
  });
});

describe("Retry with preferOffline and the same pack (POSTV6-MAP-01)", () => {
  it("remounts, resets failure and restarts the bounded load timer after a failed load", () => {
    const map = mountedMap({ pack: newPack(), preferOffline: true });
    const first = map.state.mode;
    expect(map.state.pendingTimers).toBe(1);
    vi.advanceTimersByTime(10_000);
    expect(map.state).toMatchObject({ failed: true, ready: false });

    map.retry();
    expect(map.state.mode).not.toBe(first);
    expect(map.state).toMatchObject({ mounts: 2, failed: false, ready: false, waiting: false });
    expect(map.state.pendingTimers).toBe(1);
    // The new page is bounded too: it fails again after 10 s if it never reports ready.
    vi.advanceTimersByTime(9_999);
    expect(map.state.failed).toBe(false);
    vi.advanceTimersByTime(1);
    expect(map.state.failed).toBe(true);
  });

  it("rejects the old page's late ready, no3d and pin; accepts the new page", () => {
    const map = mountedMap({ pack: newPack(), preferOffline: true });
    const old = map.state.mode;
    vi.advanceTimersByTime(10_000);
    map.retry();
    expect(map.message(old, { type: "ready" })).toBe(false);
    expect(map.message(old, { type: "no3d", reason: "webgl" })).toBe(false);
    expect(map.message(old, { type: "pin", coordinate: [-0.1, 51.5] })).toBe(false);
    expect(map.message(old, { type: "bytes", id: 1, offset: 0, length: 10 })).toBe(false);
    expect(map.state.ready).toBe(false);
    expect(map.pins).toEqual([]);

    const current = map.state.mode;
    // Pin validation is still applied on the new page.
    expect(map.message(current, { type: "pin", coordinate: [500, 51.5] })).toBe(false);
    expect(map.message(current, { type: "ready" })).toBe(true);
    expect(map.state).toMatchObject({ ready: true, failed: false, pendingTimers: 0 });
    expect(map.message(current, { type: "pin", coordinate: [-0.1, 51.5] })).toBe(true);
    expect(map.pins).toEqual([[-0.1, 51.5]]);
  });

  it("Retry from the not-ready (still loading) state also reloads", () => {
    const map = mountedMap({ pack: newPack(), preferOffline: true });
    const first = map.state.mode;
    vi.advanceTimersByTime(3_000);
    map.retry();
    expect(map.state.mode).not.toBe(first);
    vi.advanceTimersByTime(7_000);
    // The old page's timer was cleared: no failure 10 s after the first page started.
    expect(map.state.failed).toBe(false);
  });

  it("never replays a consumed zoom on Retry, view, source, theme or offline changes; fresh taps work", () => {
    const pack = newPack();
    const map = mountedMap({ pack, preferOffline: true });
    map.message(map.state.mode, { type: "ready" });
    map.tap("zoomIn");
    expect(zooms(map.posted)).toBe(1);

    const readyAgain = () => map.message(map.state.mode, { type: "ready" });
    map.retry();
    readyAgain();
    map.set({ view: "3d" });
    map.set({ dark: true });
    map.set({ preferOffline: false });
    readyAgain();
    map.set({ preferOffline: true });
    readyAgain();
    map.set({ pack: newPack("<new shell>") });
    readyAgain();
    expect(zooms(map.posted)).toBe(1);

    map.tap("zoomIn");
    map.tap("zoomIn");
    expect(zooms(map.posted)).toBe(3);
  });
});

describe("other map paths keep working", () => {
  it("online Retry still remounts the online page", () => {
    const map = mountedMap({ pack: null, preferOffline: false });
    const first = map.state.mode;
    vi.advanceTimersByTime(8_000);
    expect(map.state.waiting).toBe(true);
    map.retry();
    expect(map.state.mode).not.toBe(first);
    expect(map.state).toMatchObject({ waiting: false, failed: false, ready: false });
  });

  it("an online failure with a pack falls back to it, and Retry goes back online", () => {
    const map = mountedMap({ pack: newPack(), preferOffline: false });
    expect(map.state.mode).toMatch(/^online-/);
    vi.advanceTimersByTime(10_000);
    expect(map.state.mode).toMatch(/^offline-london-/);
    expect(map.state.failed).toBe(false);
    map.retry();
    expect(map.state.mode).toMatch(/^online-/);
  });

  it("a new pack instance is a new page; re-renders with the same pack are not", () => {
    const map = mountedMap({ pack: newPack(), preferOffline: true });
    const first = map.state.mode;
    map.message(first, { type: "ready" });
    map.set({ dark: true });
    expect(map.state).toMatchObject({ mode: first, mounts: 1, ready: true });
    map.set({ pack: newPack("<re-downloaded>") });
    expect(map.state.mode).not.toBe(first);
    expect(map.state.ready).toBe(false);
  });
});

describe("JourneyMap wiring (source check for the lifecycle replayed above)", () => {
  const map = readFileSync(path.join(__dirname, "../components/nexora/JourneyMap.tsx"), "utf8");
  it("keys every page with mapPageKey including the attempt", () => {
    expect(map).toMatch(/const mode = mapPageKey\(\{[\s\S]*?offline: useOffline,[\s\S]*?attempt,\s*\}\)/);
    expect(map).not.toMatch(/`offline-\$\{/);
    expect(map).toMatch(/key=\{mode\}/);
    expect(map).toMatch(/key: mode/);
  });
  it("a new key resets state and restarts the load timers; Retry bumps the attempt", () => {
    expect(map).toMatch(/if \(seenMode !== mode\) \{\s*setSeenMode\(mode\);\s*setReady\(false\);\s*setFailed\(false\);\s*setWaiting\(false\);/);
    expect(map).toMatch(/\}, \[ready, mode, useOffline, timers\.wakingAfterMs, timers\.failAfterMs\]\);/);
    expect(map).toMatch(/setAttempt\(\(a\) => a \+ 1\)/);
  });
});
