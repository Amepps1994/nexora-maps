import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLatestOnly } from "../lib/nexora-controllers";
import {
  placeSet,
  searchSet,
  sheetPlacesCredit,
  type PlaceSet,
} from "../lib/places-credit";

/**
 * V5-POI-01: the category list ("browse") and the home highlights are fetched
 * independently, and each reply names its own provider. A late reply for one list must
 * not relabel the other. These tests drive the same request controllers the hook uses
 * (createLatestOnly for browse, an AbortController per highlights cell) with deferred
 * replies that resolve out of order.
 */

const read = (file: string) =>
  readFileSync(join(__dirname, "..", file), "utf8").replace(/\r\n/g, "\n");

const OSM = "© OpenStreetMap contributors";
const LIQ = "Nearby by LocationIQ.com · © OpenStreetMap contributors";

type P = { id: string };
type Reply = { places: P[]; attribution: string };

function deferred() {
  let resolve!: (r: Reply) => void;
  const promise = new Promise<Reply>((r) => (resolve = r));
  return { promise, resolve };
}

const reply = (attribution: string, ...ids: string[]): Reply => ({
  places: ids.map((id) => ({ id })),
  attribution,
});

/** The hook's places state, reduced to what the credits depend on. */
function harness() {
  const state = {
    browsing: false,
    search: null as PlaceSet<P> | null,
    highlights: null as PlaceSet<P> | null,
  };
  const nearbyReq = createLatestOnly();
  return {
    state,
    credit: () => sheetPlacesCredit(state),
    /** Like browse() in hooks/use-nexora.ts. */
    browse(task: Promise<Reply>) {
      state.browsing = true;
      return nearbyReq.run(() => task, {
        onResult: (r) => (state.search = placeSet(r)),
      });
    },
    /** Like the highlights effect in hooks/use-nexora.ts. */
    highlights(task: Promise<Reply>) {
      const controller = new AbortController();
      const done = task.then((r) => {
        if (controller.signal.aborted) return;
        state.highlights = placeSet(r, 8);
      });
      return { done, abort: () => controller.abort() };
    },
    /** Address search: results with no places credit. */
    addressSearch(places: P[]) {
      nearbyReq.cancel();
      state.browsing = false;
      state.search = searchSet(places);
    },
    closeBrowse() {
      nearbyReq.cancel();
      state.browsing = false;
      state.search = searchSet(null);
    },
  };
}

describe("per-collection places credit (V5-POI-01)", () => {
  it("a late highlights reply does not relabel the category list", async () => {
    const h = harness();
    const parks = deferred();
    const home = deferred();
    const browsing = h.browse(parks.promise);
    const highlights = h.highlights(home.promise);
    parks.resolve(reply(LIQ, "park-1")); // Overpass down: fallback served the list
    await browsing;
    expect(h.credit()).toBe(LIQ);
    home.resolve(reply(OSM, "h-1", "h-2")); // highlights arrive later, from Overpass
    await highlights.done;
    expect(h.state.search).toEqual({ places: [{ id: "park-1" }], attribution: LIQ });
    expect(h.state.highlights?.attribution).toBe(OSM);
    expect(h.credit()).toBe(LIQ);
  });

  it("a late category reply does not relabel the highlights", async () => {
    const h = harness();
    const home = deferred();
    const food = deferred();
    const highlights = h.highlights(home.promise);
    const browsing = h.browse(food.promise);
    food.resolve(reply(OSM, "cafe-1"));
    home.resolve(reply(LIQ, "h-1"));
    await Promise.all([browsing, highlights.done]);
    expect(h.state.highlights).toEqual({ places: [{ id: "h-1" }], attribution: LIQ });
    expect(h.state.search?.attribution).toBe(OSM);
    expect(h.credit()).toBe(OSM);
    // Leaving the category: the sheet now lists matches among the highlights.
    h.closeBrowse();
    expect(h.credit()).toBe(LIQ);
  });

  it("an older category reply that arrives last is dropped with its credit", async () => {
    const h = harness();
    const first = deferred();
    const second = deferred();
    const a = h.browse(first.promise);
    const b = h.browse(second.promise);
    second.resolve(reply(OSM, "fuel-1"));
    await b;
    first.resolve(reply(LIQ, "parking-1"));
    await a;
    expect(h.state.search).toEqual({ places: [{ id: "fuel-1" }], attribution: OSM });
    expect(h.credit()).toBe(OSM);
  });

  it("a highlights reply for an old cell is dropped with its credit", async () => {
    const h = harness();
    const oldCell = deferred();
    const newCell = deferred();
    const old = h.highlights(oldCell.promise);
    old.abort(); // the anchor moved to another cell
    const current = h.highlights(newCell.promise);
    newCell.resolve(reply(OSM, "new-1"));
    await current.done;
    oldCell.resolve(reply(LIQ, "old-1"));
    await old.done;
    expect(h.state.highlights).toEqual({ places: [{ id: "new-1" }], attribution: OSM });
  });

  it("shows no places credit while a category loads or for address results", async () => {
    const h = harness();
    h.highlights(Promise.resolve(reply(OSM, "h-1")));
    await Promise.resolve();
    const pending = deferred();
    void h.browse(pending.promise);
    expect(h.credit()).toBeNull(); // nothing listed yet, so nothing to credit
    h.addressSearch([{ id: "addr-1" }]);
    expect(h.credit()).toBeNull(); // the geocoder's own credit is shown instead
    pending.resolve(reply(LIQ, "late"));
    await new Promise((r) => setTimeout(r, 0));
    expect(h.state.search?.attribution).toBeNull();
  });

  it("keeps eight highlights and their credit together", () => {
    const set = placeSet(reply(OSM, ...Array.from({ length: 12 }, (_, i) => `p${i}`)), 8);
    expect(set.places).toHaveLength(8);
    expect(set.attribution).toBe(OSM);
    expect(sheetPlacesCredit({ browsing: false, search: null, highlights: null })).toBeNull();
    expect(
      sheetPlacesCredit({ browsing: false, search: null, highlights: { places: [], attribution: OSM } }),
    ).toBeNull();
  });
});

describe("the hook and sheet use per-collection credit", () => {
  const hook = read("hooks/use-nexora.ts");
  const panels = read("components/nexora/Panels.tsx");

  it("has no single shared credit written by both lists", () => {
    expect(hook).not.toMatch(/setPlacesAttribution/);
    expect(hook).toMatch(/setSearchList\(placeSet\(reply\)\)/);
    expect(hook).toMatch(/setHighlights\(placeSet\(reply, 8\)\)/);
  });

  it("keeps the names NexoraApp reads", () => {
    for (const name of ["searchResults", "highlights", "browsing", "placesAttribution"])
      expect(hook).toMatch(new RegExp(`^\\s+${name}[,:]`, "m"));
    expect(hook).toMatch(/browseAttribution:/);
    expect(hook).toMatch(/highlightsAttribution:/);
  });

  it("the sheet only credits places when the list has a credit", () => {
    expect(panels).toMatch(/n\.placesAttribution &&\s*\(n\.browsing/);
  });
});
