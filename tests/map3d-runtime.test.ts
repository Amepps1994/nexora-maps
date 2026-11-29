/**
 * Runtime test of the MapLibre map page (V4-MAP-01/02/03/04, GEO-003) in a real headless
 * Chromium with WebGL (SwiftShader). Network is fully stubbed: the page, MapLibre from
 * server/nexora/map-assets, and a tiny OpenFreeMap-shaped style whose tiles are empty
 * (or fail, per test). Nothing leaves the machine.
 *
 * Browser: NEXORA_CHROMIUM, else Google Chrome (present on GitHub's ubuntu runners), else
 * the Playwright Chromium in /opt/pw-browsers. Without one the suite is skipped locally and
 * fails when NEXORA_REQUIRE_BROWSER=1 (set in CI) or CI is set.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page, type Route } from "playwright-core";
import {
  MAP3D_STYLES,
  buildMap3dDocument,
  map3dDocumentCsp,
} from "../server/nexora/map3d-document";

const ORIGIN = "http://nexora.test";
const ASSETS = path.join(__dirname, "../server/nexora/map-assets");

function findBrowser(): string | null {
  const candidates = [
    process.env.NEXORA_CHROMIUM,
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  try {
    for (const dir of readdirSync("/opt/pw-browsers"))
      if (/^chromium-\d+$/.test(dir))
        candidates.push(`/opt/pw-browsers/${dir}/chrome-linux64/chrome`, `/opt/pw-browsers/${dir}/chrome-linux/chrome`);
  } catch {
    // No Playwright browsers folder.
  }
  return candidates.find((c): c is string => Boolean(c && existsSync(c))) ?? null;
}

const executablePath = findBrowser();
// V5-QA-01: CI sets NEXORA_REQUIRE_BROWSER=1 (.github/workflows/ci.yml), so a missing browser is a failure
// there instead of 10 silent skips. Set it on the PC too before a release run to prove the suite ran.
const browserRequired = process.env.NEXORA_REQUIRE_BROWSER === "1" || Boolean(process.env.CI);
if (!executablePath && browserRequired)
  throw new Error(
    "map3d runtime test needs Chromium (NEXORA_REQUIRE_BROWSER=1 or CI): set NEXORA_CHROMIUM to a Chrome/Chromium binary",
  );

type Coord = [number, number];
type Message = { type: string; reason?: string; paused?: boolean };
type Camera = {
  flat: boolean;
  ready: boolean;
  paused: boolean;
  center: Coord;
  zoom: number;
  bearing: number;
  pitch: number;
  bounds: [number, number, number, number];
  moving: boolean;
  layers: string[];
  /** Zoom commands this page has run (V6-MAP-02). */
  commandsRun: number;
};

/** OpenMapTiles-shaped style: one vector source (so buildings get added) and no labels. */
function stubStyle(color: string) {
  return {
    version: 8,
    sources: {
      openmaptiles: {
        type: "vector",
        tiles: ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"],
        minzoom: 0,
        maxzoom: 14,
      },
    },
    layers: [
      { id: "background", type: "background", paint: { "background-color": color } },
      { id: "water", type: "fill", source: "openmaptiles", "source-layer": "water" },
    ],
  };
}

type Net = {
  /** Style response: JSON, an HTTP error status, or "hang" (never answers). */
  light?: object | number | "hang";
  dark?: object | number | "hang";
  /** Tile status: 200 (empty tile) or an error status. */
  tiles?: number;
  /** Delay before the light style answers, in ms. */
  lightDelayMs?: number;
};

const ROUTE: Coord[] = [
  [-0.135, 51.53],
  [-0.12, 51.535],
  [-0.1, 51.525],
];
/** Well outside the page's starting view, so only a fit can bring it on screen. */
const FAR: Coord[] = [
  [-0.01, 51.47],
  [0.005, 51.478],
  [0.02, 51.474],
];

let browser: Browser;

async function openMap(opts: { view?: "2d"; net?: Net; test?: Record<string, number> } = {}) {
  const net: Net = { light: stubStyle("#eef2ee"), dark: stubStyle("#0b1220"), tiles: 200, ...opts.net };
  const page = await browser.newPage({ viewport: { width: 400, height: 760 } });
  await page.addInitScript((test) => {
    const w = window as unknown as Record<string, unknown>;
    const msgs: unknown[] = [];
    w.__msgs = msgs;
    // The native bridge, as in the app's WebView.
    w.ReactNativeWebView = { postMessage: (m: string) => msgs.push(JSON.parse(m)) };
    if (test) w.nexoraMapTest = test;
  }, opts.test ?? null);
  const style = async (route: Route, value: Net["light"], delayMs = 0) => {
    if (value === "hang") return; // Never answered; aborted when the page closes.
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (typeof value === "number") return route.fulfill({ status: value, body: "down" });
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(value) });
  };
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const href = url.origin + url.pathname;
    if (href === `${ORIGIN}/api/nexora/map3d`)
      return route.fulfill({
        status: 200,
        contentType: "text/html",
        headers: { "Content-Security-Policy": map3dDocumentCsp() },
        body: buildMap3dDocument([]),
      });
    if (url.origin === ORIGIN && url.pathname.startsWith("/api/nexora/map-assets/")) {
      const name = path.basename(url.pathname);
      return route.fulfill({
        status: 200,
        contentType: name.endsWith(".css") ? "text/css" : "application/javascript",
        body: readFileSync(path.join(ASSETS, name)),
      });
    }
    if (href === MAP3D_STYLES.light) return style(route, net.light, net.lightDelayMs);
    if (href === MAP3D_STYLES.dark) return style(route, net.dark);
    if (url.hostname === "tiles.openfreemap.org" && url.pathname.endsWith(".pbf"))
      return net.tiles === 200
        ? route.fulfill({ status: 200, contentType: "application/x-protobuf", body: Buffer.alloc(0) })
        : route.fulfill({ status: net.tiles ?? 500, body: "" });
    return route.abort();
  });
  await page.goto(`${ORIGIN}/api/nexora/map3d?${opts.view ? `view=${opts.view}&` : ""}attempt=0`);
  return page;
}

const messages = (page: Page) => page.evaluate(() => (window as unknown as { __msgs: Message[] }).__msgs);
const camera = (page: Page) =>
  page.evaluate(() => (window as unknown as { nexoraCamera: () => Camera }).nexoraCamera());
const update = (page: Page, data: Record<string, unknown>) =>
  page.evaluate((d) => (window as unknown as { nexoraUpdate: (d: unknown) => void }).nexoraUpdate(d), {
    controlTop: 120,
    dark: false,
    reducedMotion: true,
    places: [],
    ...data,
  });

async function waitForMessage(page: Page, type: string, timeout = 10000) {
  await page.waitForFunction(
    (t) => (window as unknown as { __msgs: Message[] }).__msgs.some((m) => m.type === t),
    type,
    { timeout },
  );
  return (await messages(page)).find((m) => m.type === type)!;
}

/** Camera settled: not animating, and a frame has been drawn since. */
async function settled(page: Page) {
  await page.waitForFunction(
    () => !(window as unknown as { nexoraCamera: () => Camera }).nexoraCamera().moving,
    undefined,
    { timeout: 5000 },
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
  return camera(page);
}

function contains(bounds: Camera["bounds"], points: Coord[]) {
  const [w, s, e, n] = bounds;
  return points.every(([x, y]) => x >= w && x <= e && y >= s && y <= n);
}

function distanceDeg(a: Coord, b: Coord) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

describe.skipIf(!executablePath)("MapLibre map page in Chromium", () => {
  beforeAll(async () => {
    browser = await chromium.launch({
      executablePath: executablePath!,
      headless: true,
      args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
    });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it("V4-MAP-04: posts ready only after the style has loaded", async () => {
    const page = await openMap({ net: { lightDelayMs: 800 } });
    await page.waitForTimeout(300);
    expect((await messages(page)).some((m) => m.type === "ready")).toBe(false);
    await waitForMessage(page, "ready");
    expect((await camera(page)).ready).toBe(true);
    expect((await messages(page)).some((m) => m.type === "no3d")).toBe(false);
    await page.close();
  }, 30000);

  it("V4-MAP-01: frames a route that arrived before the style loaded", async () => {
    const page = await openMap({ net: { lightDelayMs: 800 } });
    await page.waitForFunction(() => typeof (window as unknown as { nexoraUpdate?: unknown }).nexoraUpdate === "function");
    // Sent while the style is still loading, as when switching 2D -> 3D with a route planned.
    expect(contains((await camera(page)).bounds, FAR)).toBe(false);
    await update(page, { route: FAR });
    await waitForMessage(page, "ready");
    const cam = await settled(page);
    expect(contains(cam.bounds, FAR)).toBe(true);
    expect(cam.zoom).toBeGreaterThan(12.6);
    await page.close();
  }, 30000);

  it("V4-MAP-01: frames a new route once, then leaves the camera to the user", async () => {
    const page = await openMap();
    await waitForMessage(page, "ready");
    await update(page, { route: FAR });
    let cam = await settled(page);
    expect(contains(cam.bounds, FAR)).toBe(true);
    // Same route again (e.g. a GPS tick) after the user zoomed in: no refit.
    const fitted = cam.zoom;
    await update(page, { route: FAR, command: "zoomIn" });
    cam = await settled(page);
    expect(cam.zoom).toBeCloseTo(fitted + 1, 1);
    await update(page, { route: FAR });
    cam = await settled(page);
    expect(cam.zoom).toBeCloseTo(fitted + 1, 1);
    const route2: Coord[] = [
      [-0.2, 51.5],
      [-0.19, 51.505],
    ];
    await update(page, { route: route2 });
    cam = await settled(page);
    expect(contains(cam.bounds, route2)).toBe(true);
    await page.close();
  }, 30000);

  it("V6-MAP-02 reproduction: a host that keeps the command in every update zooms on each one", async () => {
    // Before V6 the hook left `command: "zoomIn"` in MapData, so a GPS fix or traffic refresh
    // after one tap zoomed again. Pages keep this legacy behaviour for commands without an id.
    const page = await openMap();
    await waitForMessage(page, "ready");
    await update(page, { route: FAR });
    const start = (await settled(page)).zoom;
    // Settled between updates: a zoom started while another animates replaces it.
    for (const gps of [[-0.01, 51.47], [-0.009, 51.471], [-0.008, 51.472]]) {
      await update(page, { route: FAR, gps, command: "zoomIn" });
      await settled(page);
    }
    const cam = await settled(page);
    expect(cam.commandsRun).toBe(3);
    expect(cam.zoom).toBeCloseTo(start + 3, 1);
    await page.close();
  }, 30000);

  it("V6-MAP-02: a command id runs once across updates and a theme change; a new tap runs again", async () => {
    const page = await openMap();
    await waitForMessage(page, "ready");
    await update(page, { route: FAR });
    const start = (await settled(page)).zoom;
    const tap1 = { command: "zoomIn", commandId: 1 };
    await update(page, { route: FAR, ...tap1 });
    await settled(page);
    // The same update delivered again, then unrelated updates (GPS, traffic) that still carry it.
    await update(page, { route: FAR, ...tap1 });
    await update(page, { route: FAR, gps: [-0.01, 51.47], ...tap1 });
    await update(page, { route: FAR, traffic: [], ...tap1 });
    let cam = await settled(page);
    expect(cam.commandsRun).toBe(1);
    expect(cam.zoom).toBeCloseTo(start + 1, 1);
    // A theme change reloads the style and re-renders the last update, command included.
    await update(page, { route: FAR, dark: true, ...tap1 });
    await page.waitForFunction(() => (window as unknown as { nexoraCamera: () => Camera }).nexoraCamera().ready);
    cam = await settled(page);
    expect(cam.commandsRun).toBe(1);
    // Two fresh identical taps are two commands.
    for (const [command, commandId] of [["zoomIn", 2], ["zoomIn", 3], ["zoomOut", 4]] as const) {
      await update(page, { route: FAR, dark: true, command, commandId });
      await settled(page);
    }
    cam = await settled(page);
    expect(cam.commandsRun).toBe(4);
    expect(cam.zoom).toBeCloseTo(start + 2, 1);
    await page.close();
  }, 30000);

  it("V4-MAP-02/03: a pan pauses follow until Recenter; small heading changes are ignored", async () => {
    const page = await openMap();
    await waitForMessage(page, "ready");
    const a: Coord = [-0.125, 51.53];
    await update(page, { route: ROUTE, follow: true, gps: a, heading: 90 });
    let cam = await settled(page);
    expect(cam.pitch).toBeCloseTo(60, 0);
    expect(cam.bearing).toBeCloseTo(90, 0);
    expect(cam.zoom).toBeCloseTo(16, 1);
    // GPS drift: under the threshold, the camera does not turn.
    await update(page, { route: ROUTE, follow: true, gps: a, heading: 92 });
    cam = await settled(page);
    expect(cam.bearing).toBeCloseTo(90, 0);
    await update(page, { route: ROUTE, follow: true, gps: a, heading: 120 });
    cam = await settled(page);
    expect(cam.bearing).toBeCloseTo(120, 0);

    // The user drags the map.
    // MapLibre applies gestures on animation frames, so on a slow (SwiftShader) runner a
    // quick drag can be lost before its first frame. Move a frame at a time, keep the
    // button down until the page reports the pause, and try the gesture again if a cold
    // renderer dropped it (the map did not move at all).
    const frame = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    const pausedMsg = async () => (await messages(page)).find((m) => m.type === "follow");
    for (let attempt = 0; attempt < 4 && !(await pausedMsg()); attempt++) {
      await page.mouse.move(200, 300);
      await page.waitForTimeout(100 * attempt);
      await page.mouse.down();
      for (let i = 1; i <= 12 && !(await pausedMsg()); i++) {
        await page.mouse.move(200 + i * 10, 300 + i * 10);
        await frame();
        await page.waitForTimeout(20 * attempt);
      }
      await page.mouse.up();
      await frame();
    }
    const paused = await waitForMessage(page, "follow", 2000);
    expect(paused.paused).toBe(true);
    const afterPan = await settled(page);
    expect(afterPan.paused).toBe(true);

    // Next GPS fixes do not snap the camera back.
    const b: Coord = [-0.123, 51.531];
    await update(page, { route: ROUTE, follow: true, gps: b, heading: 120, recenter: 0 });
    await update(page, { route: ROUTE, follow: true, gps: [-0.122, 51.5315], heading: 125, recenter: 0 });
    cam = await settled(page);
    expect(distanceDeg(cam.center, afterPan.center)).toBeLessThan(1e-6);

    // Recenter: follows again at the standard zoom.
    await update(page, { route: ROUTE, follow: true, gps: b, heading: 125, recenter: 1 });
    cam = await settled(page);
    expect(cam.paused).toBe(false);
    expect(distanceDeg(cam.center, afterPan.center)).toBeGreaterThan(1e-4);
    expect(cam.zoom).toBeCloseTo(16, 1);
    expect(cam.bearing).toBeCloseTo(125, 0);
    await page.close();
  }, 40000);

  it("V4-MAP-04: a style that fails to load sends no3d, not ready", async () => {
    const page = await openMap({ net: { light: 503 } });
    const msg = await waitForMessage(page, "no3d");
    expect(msg.reason).toBe("load");
    expect((await messages(page)).some((m) => m.type === "ready")).toBe(false);
    await page.close();
  }, 30000);

  it("V4-MAP-04: a theme change whose style never loads still falls back", async () => {
    const page = await openMap({ net: { dark: "hang" }, test: { styleTimeoutMs: 1500 } });
    await waitForMessage(page, "ready");
    await update(page, { dark: true });
    const msg = await waitForMessage(page, "no3d", 6000);
    expect(msg.reason).toBe("load");
    await page.close();
  }, 30000);

  it("V4-MAP-04: basemap tiles that keep failing while online send no3d", async () => {
    const page = await openMap({ net: { tiles: 500 }, test: { tileErrors: 3 } });
    const msg = await waitForMessage(page, "no3d");
    expect(msg.reason).toBe("load");
    await page.close();
  }, 30000);

  it("V4-MAP-04: a lost WebGL context sends no3d", async () => {
    const page = await openMap();
    await waitForMessage(page, "ready");
    const lost = await page.evaluate(() => {
      const canvas = document.querySelector("canvas.maplibregl-canvas") as HTMLCanvasElement;
      const gl = (canvas.getContext("webgl2") || canvas.getContext("webgl")) as WebGLRenderingContext | null;
      const ext = gl?.getExtension("WEBGL_lose_context");
      ext?.loseContext();
      return Boolean(ext);
    });
    expect(lost).toBe(true);
    const msg = await waitForMessage(page, "no3d");
    expect(msg.reason).toBe("webgl");
    await page.close();
  }, 30000);

  it("GEO-003: ?view=2d is a flat, north-up map with no buildings that never tilts", async () => {
    const page = await openMap({ view: "2d" });
    await waitForMessage(page, "ready");
    let cam = await camera(page);
    expect(cam.flat).toBe(true);
    expect(cam.layers).toContain("nx-route-line");
    expect(cam.layers).not.toContain("nx-buildings");
    await update(page, { route: FAR });
    cam = await settled(page);
    expect(contains(cam.bounds, FAR)).toBe(true);
    expect(cam.pitch).toBe(0);
    expect(cam.bearing).toBe(0);
    // Guidance payloads do not tilt or turn the flat map.
    await update(page, { route: ROUTE, follow: true, gps: [-0.125, 51.53], heading: 90 });
    cam = await settled(page);
    expect(cam.pitch).toBe(0);
    expect(cam.bearing).toBe(0);
    await page.close();
  }, 30000);

  it("3D page adds extruded buildings over the vector source", async () => {
    const page = await openMap();
    await waitForMessage(page, "ready");
    const cam = await camera(page);
    expect(cam.flat).toBe(false);
    expect(cam.layers).toContain("nx-buildings");
    await page.close();
  }, 30000);
});
