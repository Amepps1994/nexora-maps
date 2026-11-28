# V5 feature backlog (after the release gates)

Only verified gaps. Score = value × reach × confidence / effort, each on 1–5; effort in developer days separately.
Every feature stays behind the 1.4.0 gates unless Andrew reprioritises.

| ID | Feature | Present today | V | R | C | E | Score | Days |
|---|---|---|---|---|---|---|---|---|
| V4-FEAT-01 | Search this area | Absent: nearby uses GPS or route anchor only (`hooks/use-nexora.ts` browse) | 4 | 4 | 4 | 2 | 32 | 1–2 |
| V4-FEAT-02 | Place details from OSM tags | Partial: name, category, distance only (`shared/nexora/places.ts`) | 4 | 4 | 4 | 2 | 32 | 1–2 |
| FEAT-003 | Recent searches and destinations | Partial: saved places and trips exist; no recents list | 3 | 4 | 4 | 2 | 24 | 1–2 |
| V4-FEAT-03 | Camera preferences (north/heading-up, 2D in guidance) | Absent; pan pause exists | 3 | 3 | 3 | 1 | 27 | 0.5–1 |
| V4-FEAT-04 | GPX export of a planned route | Absent | 2 | 2 | 4 | 1 | 16 | 0.5–1 |
| V4-FEAT-05 | Offline update and storage UI | Partial: install/delete; no size or update badge | 3 | 2 | 4 | 2 | 12 | 1–2 |
| FEAT-004 | Debounced search suggestions | Absent; explicit search only | 3 | 4 | 2 | 2 | 12 | 1–2 |
| V5-FEAT-06 | Journey planner friction (discovery) | Three-stop reorder, departure time, profiles, TfL, saved trips exist | 3 | 3 | 2 | 1 | 18 | 0.5–1 |

## V4-FEAT-01 — Search this area
- Story: I pan to another town and want cafés there without moving my location.
- MVP: the map page reports `moveend` centre (debounced, user gestures only, not programmatic camera moves); a chip
  "Search this area" appears when the centre is more than one cell (~500 m) from the last nearby anchor; no provider
  call until tapped. Results labelled with the area, category, loading/empty/error and provider credit (uses the
  per-collection attribution from V5-POI-01).
- Non-goals: automatic refresh on pan, clustering (measure pin counts first).
- Files: `server/nexora/map3d-document.ts`, `map-document.ts`, `hooks/use-nexora.ts`, `Panels.tsx`.
- Tests: pan vs programmatic update; stale slow reply after a second search; offline; location denied.
- Privacy: map centre is sent at 3 dp, same as nearby.

## V4-FEAT-02 — Place details
- MVP: show `opening_hours` (raw, with "check before you go"), `cuisine`, `wheelchair`, `website`, `phone`, and
  charging/parking tags when present in Overpass data; hide missing fields; links only `http(s)` and `tel:`.
- Non-goals: reviews, live availability, scraping, invented hours.
- Data: extend the cached place entry with an allow-listed `tags` object; check cache size growth (< 2x).
- Tests: tag allow-list, link protocol filter, screens test for missing fields.

## FEAT-003 — Recents
- MVP: on-device list of the last 10 chosen destinations, clear button, opt-out in Settings, never uploaded.
- Migration: new AsyncStorage key; no change to saved places.

## V4-FEAT-03 — Camera preferences
- North-up / heading-up toggle and "2D during guidance", saved in prefs; user pan always honoured; no extra provider
  traffic. Validate on a device.

## V4-FEAT-04 — GPX export
- GPX 1.1 with `rte`/`rtept` and waypoints, lon/lat order checked, sanitised name, share sheet only, warning that the
  route may reveal home. Import stays out of scope.

## V4-FEAT-05 / FEAT-006 — Offline management
- Version, size and date per pack, update-available badge from the catalogue, estimated download; cancel/retry already
  exist. Static immutable hosting outside Render (FEAT-006) before multiple regions. No offline routing claims.

## Discovery only (no commitment)
FEAT-002 lanes (only from OSRM intersection data), FEAT-007 screen-off guidance (foreground service, Play policy),
FEAT-008 self-hosted GB OSRM (cost study), transit (TfL disruptions are not routing), EV planning (authoritative data
only), iOS/CarPlay after a native build exists. No accounts, sync, AI or community features without evidenced need.
