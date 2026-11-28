/**
 * Map page lifecycle in a real headless Chromium (WS-O). Network is fully stubbed; nothing
 * leaves the machine.
 *
 * - V5-MAP-01: JourneyMap on web accepts a page message when `event.source` is the iframe's
 *   contentWindow. This shows that a reused iframe keeps the same contentWindow across a `src`
 *   change, so a late message from the old page passes that check, and that a new iframe per
 *   page (JourneyMap's `key: mode`) rejects it. The native WebView already remounts per page.
 * - GEO-003 residual: the Leaflet fallback page, served with the server's
 *   `Referrer-Policy: no-referrer`, still sends the app user agent and its origin as Referer
 *   on OpenStreetMap tile requests, as the OSM tile usage policy asks.
 *
 * Browser lookup matches tests/map3d-runtime.test.ts: skipped locally without one, fails on CI
 * or with NEXORA_REQUIRE_BROWSER=1.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright-core";
import { buildMapDocument } from "../server/nexora/map-document";
import { mapDocumentCsp } from "../server/nexora/routes";
import { appIdentity } from "../shared/nexora/app-identity";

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
// V5-QA-01: same gate as map3d-runtime: a missing browser fails when CI or NEXORA_REQUIRE_BROWSER=1.
if (!executablePath && (process.env.NEXORA_REQUIRE_BROWSER === "1" || process.env.CI))
  throw new Error("map lifecycle runtime test needs Chromium (NEXORA_REQUIRE_BROWSER=1 or CI): set NEXORA_CHROMIUM");

/** A stand-in map page: it can post a message to the app the way the real pages' send() does. */
const STUB_PAGE = (name: string) =>
  `<!doctype html><title>${name}</title><script>window.post=function(t){window.parent.postMessage({nexora:true,type:t,page:${JSON.stringify(
    name,
  )}},${JSON.stringify(ORIGIN)});};</script>`;

/**
 * The app side: the same acceptance check as JourneyMap's window listener. `reuse` keeps one
 * iframe and changes its src (the old JourneyMap); otherwise each page gets a new iframe.
 */
const APP_PAGE = `<!doctype html><body><script>
window.accepted=[];var frame=null;
addEventListener('message',function(e){
  if(e.source!==(frame&&frame.contentWindow)||e.origin!==${JSON.stringify(ORIGIN)}||!e.data||!e.data.nexora)return;
  accepted.push(e.data.type+'@'+e.data.page);});
window.show=function(src,reuse){return new Promise(function(done){
  if(!reuse||!frame){if(frame)frame.remove();frame=document.createElement('iframe');document.body.appendChild(frame);}
  frame.onload=function(){done();};frame.src=src;});};
// The old page posts, then the app switches page in the same task, before the message is delivered.
window.switchAfterLatePost=function(next,reuse){frame.contentWindow.post('no3d');return show(next,reuse);};
</script></body>`;

let browser: Browser;

async function openApp(): Promise<Page> {
  const page = await browser.newPage();
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) return route.abort();
    const body = url.pathname === "/app" ? APP_PAGE : STUB_PAGE(url.pathname.slice(1));
    return route.fulfill({ status: 200, contentType: "text/html", body });
  });
  await page.goto(`${ORIGIN}/app`);
  return page;
}

describe.skipIf(!executablePath)("map page lifecycle in Chromium", () => {
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: executablePath!, headless: true, args: ["--no-sandbox"] });
  }, 30000);
  afterAll(async () => {
    await browser?.close();
  });

  it("reproduces V5-MAP-01: a reused iframe lets the old page's late message through", async () => {
    const page = await openApp();
    await page.evaluate(() => (window as any).show("/vector-2d", true));
    await page.evaluate(() => (window as any).switchAfterLatePost("/vector-3d", true));
    await page.waitForTimeout(100);
    // The 2D page's "no3d" is taken as the 3D page's: the app would drop to the raster map.
    expect(await page.evaluate(() => (window as any).accepted)).toEqual(["no3d@vector-2d"]);
    await page.close();
  });

  it("ignores the old page's late message when each page gets a new iframe", async () => {
    const page = await openApp();
    await page.evaluate(() => (window as any).show("/vector-2d", false));
    await page.evaluate(() => (window as any).switchAfterLatePost("/vector-3d", false));
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => (window as any).accepted)).toEqual([]);
    // The new page's own messages still arrive.
    await page.evaluate(() => (document.querySelector("iframe") as any).contentWindow.post("ready"));
    await page.waitForFunction(() => (window as any).accepted.length > 0);
    expect(await page.evaluate(() => (window as any).accepted)).toEqual(["ready@vector-3d"]);
    await page.close();
  });

  it("identifies the app and its origin on OpenStreetMap tile requests (GEO-003)", async () => {
    const ua = appIdentity({ version: "1.4.0", extra: { commit: "cf35377" } }).userAgent;
    const context = await browser.newContext({ userAgent: ua, viewport: { width: 400, height: 700 } });
    const page = await context.newPage();
    const tiles: { referer?: string; ua?: string }[] = [];
    await page.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === ORIGIN && url.pathname === "/api/nexora/map")
        return route.fulfill({
          status: 200,
          contentType: "text/html",
          // The server's baseline header (server/_core/app.ts) plus the page's own CSP.
          headers: { "Referrer-Policy": "no-referrer", "Content-Security-Policy": mapDocumentCsp() },
          body: buildMapDocument([]),
        });
      if (url.origin === ORIGIN && url.pathname.startsWith("/api/nexora/map-assets/")) {
        const name = path.basename(url.pathname);
        return route.fulfill({
          status: 200,
          contentType: name.endsWith(".css") ? "text/css" : "application/javascript",
          body: readFileSync(path.join(ASSETS, name)),
        });
      }
      if (url.hostname === "tile.openstreetmap.org") {
        const headers = await req.allHeaders();
        tiles.push({ referer: headers.referer, ua: headers["user-agent"] });
        return route.fulfill({ status: 404, body: "" });
      }
      return route.abort();
    });
    await page.goto(`${ORIGIN}/api/nexora/map`);
    await page.waitForFunction(() => document.querySelectorAll(".leaflet-tile").length > 0);
    await expect.poll(() => tiles.length).toBeGreaterThan(0);
    for (const t of tiles) {
      expect(t.ua).toBe(ua);
      // Origin only: no path or query from the page.
      expect(t.referer).toBe(`${ORIGIN}/`);
    }
    // The credit line is on screen.
    expect(await page.textContent(".nx-attr-btn")).toContain("OpenStreetMap");
    await context.close();
  }, 20000);
});
