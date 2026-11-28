/**
 * Per-collection provider credit for live places (V5-POI-01).
 *
 * The app shows two lists of live places that are fetched independently: the category
 * list in the search sheet ("browse") and the home-screen highlights. Each reply names
 * its own provider (OpenStreetMap via Overpass, or the LocationIQ fallback). The credit
 * is stored inside the same state value as the places it belongs to, so a late reply for
 * one list can never relabel the other, and a list never shows with another reply's
 * credit for even one render.
 */

/** A list of places together with the credit of the reply it came from. */
export type PlaceSet<P> = {
  places: P[];
  /**
   * Credit of the places reply, or null when the list did not come from the places
   * route (address search results: their credit is the geocoder's, shown separately).
   */
  attribution: string | null;
};

/** The list and credit from one places reply, optionally trimmed (highlights keep 8). */
export function placeSet<P>(
  reply: { places: P[]; attribution: string },
  limit?: number,
): PlaceSet<P> {
  return {
    places: limit === undefined ? reply.places : reply.places.slice(0, limit),
    attribution: reply.attribution,
  };
}

/** Search results without a places credit (address search, cleared lists). */
export function searchSet<P>(places: P[] | null): PlaceSet<P> | null {
  return places ? { places, attribution: null } : null;
}

/**
 * Which places credit the search sheet shows, or null for none.
 * - Browsing a category: the browse reply's own credit (none until it arrives).
 * - Address search results: none here (the geocoder credit is shown on its own).
 * - Otherwise the sheet lists matches among the highlights: the highlights' credit.
 */
export function sheetPlacesCredit<P>(view: {
  browsing: boolean;
  search: PlaceSet<P> | null;
  highlights: PlaceSet<P> | null;
}): string | null {
  if (view.browsing) return view.search?.attribution ?? null;
  if (view.search) return view.search.attribution;
  return view.highlights?.places.length ? view.highlights.attribution : null;
}
