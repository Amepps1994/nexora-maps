# Packet 2 review — privacy, permissions and accessibility (static, 29 Nov 2026)

Static review of source at `9fe36ca` plus the owner's manifest inspection of the 1.5.1 APK. Not legal advice and
not a runtime result.

## 1. Actual data flows (source-derived)

| Flow | Recipient | Data | Trigger | Retention known? |
|---|---|---|---|---|
| NEXORA backend (all API calls) | Render, `nexora-api-cfoh.onrender.com` | IP, request contents below | Every search/route/places call | Render logs: not documented |
| Routing (car/bike/foot) | FOSSGIS `routing.openstreetmap.de` via backend | Start, **stops/waypoints**, end coordinates | Plan route, reroute | FOSSGIS states requests are logged |
| Geocoding / search | LocationIQ `eu1.locationiq.com` via backend | Query text, bias coordinates | Search box | Provider policy; not recorded here |
| Nearby places | Overpass (`overpass-api.de`, `overpass.private.coffee`), LocationIQ fallback, via backend | Area cell / coordinates, category | Launch, category browse | Unknown |
| Map tiles | OpenFreeMap `tiles.openfreemap.org`; OSM `tile.openstreetmap.org` fallback/2D | IP, viewed tile area, User-Agent | Map view, directly from the WebView | Provider policies |
| Traffic data | TfL `api.tfl.gov.uk` via backend | None user-specific (server pull) | Server | n/a |
| Offline packs | NEXORA backend | Pack id | Download | Render logs |
| Local storage | Device (AsyncStorage `nexora-local-guest-v1`, recovery key, offline files) | Saved places, home/work, trips, prefs | Use | Until delete; **eligible for Android backup** (see §2) |

The in-app privacy panel (`Panels.tsx:1643`) still says routing sends "only the requested endpoints to OSRM" and names
only OSM for tiles. That is the old endpoint-only wording and is now incomplete (waypoints, LocationIQ, Overpass,
OpenFreeMap, backend). **V6-PRIV-01:** generate the panel text and a public notice from one table like the one above.
Controller identity, contact, retention periods and support route are owner decisions marked TBD; do not invent them,
and do not say "no data is collected" because there is no account.

Versioned export and truthful delete (V6-DATA-01, V6-DELETE-01) are delivered; preserve them. Delete deliberately
leaves offline packs and their preferences, the traffic-layer setting and the live-start acknowledgement keys
(PACKET_E.md); disclose that.

## 2. Manifest, backup and permissions (V6-PRIV-02)

| Item | Origin | Assessment | Action |
|---|---|---|---|
| `allowBackup=true`, no `fullBackupContent` / `dataExtractionRules` | Expo default; app.config.ts sets nothing | Guest store (home/work, trips) can go to Google backup and device-to-device transfer | Decide: exclude guest store via a config plugin writing `dataExtractionRules` + `fullBackupContent`, or allow and disclose |
| `POST_NOTIFICATIONS`, `ACCESS_COARSE/FINE_LOCATION` | app.config.ts | Needed | Keep |
| `RECORD_AUDIO` | blocked (PRIV-001) | OK | Verify with aapt on next APK (R-8) |
| `SYSTEM_ALERT_WINDOW` | merged from a dependency (not in app.config.ts) | No authored feature needs overlays found | Identify origin from merged manifest; block if unneeded (dev-menu origin likely, unverified) |
| Boot completed | merged | Notifications rescheduling? unverified | Identify origin; block if unneeded |
| Biometrics | merged | No authored use found | Identify origin; block if unneeded |
| Capped legacy storage | merged | Check need | Identify origin |
| Foreground-service location declarations | merged (expo-location) | Do not prove screen-off guidance; `ACCESS_BACKGROUND_LOCATION` absent, which does not rule out a correctly started foreground service | Keep LG-9 honest: "foreground only" until tested |
| File providers with broad roots | merged, not exported | Broad roots alone do not prove leakage | Review URI-grant callers |
| Exported `CarAppService` | Android Auto | Exported is required; check host validation (allow-list vs `ALLOW_ALL_HOSTS_VALIDATOR`) | Review in `@iternio/react-native-auto-play` config |
| VIEW filter `manus…://*` with `autoVerify` | app.config.ts:119-131 | Custom scheme, not an App Link; any app can send it | Allow-list accepted paths; keep scheme until an identity migration is decided (upgrade compatibility) |
| Expo updates `ENABLED=false` | packaged | No OTA JS; remote HTML/styles/data (map styles, tiles) still load at runtime | Disclose; keep style sources allow-listed |
| Lock-screen card public visibility | notifications | Shows next turn/destination on a locked phone | Owner product/privacy decision |

Package name, scheme and signing identity stay as they are until an explicit migration decision (V5-ARCH-01).

## 3. Accessibility (V6-A11Y-01, V6-A11Y-02)

Static: 72 accessibility props and 13 `hitSlop`/`minHeight` uses in `components/nexora`; no reduce-motion handling.

Acceptance: effective non-overlapping targets ≥ 48 dp Android / 44 pt iOS; modal focus entry, isolation and return;
contrast sweep of inline colours (A11Y-003); text ≥ 11 px and scaling to 200% (A11Y-004); reduced motion follows the OS
(UX-008); TalkBack per-step announcements once (A11Y-006, already implemented, device-unverified); a nonvisual
alternative for map-only content (steps list, route summary). No paywall on safety, accessibility, privacy, credits,
export or deletion.

Estimates: privacy 2–5 days, accessibility 1.5–3 days; owner review and device evidence additional.
