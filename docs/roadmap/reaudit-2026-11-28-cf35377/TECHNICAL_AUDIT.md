# V5 technical audit (cf35377)

Each finding is labelled **CONFIRMED CODE DEFECT**, **REPRODUCED RUNTIME DEFECT**, **RISK/HYPOTHESIS** or
**FEATURE PROPOSAL**. Line numbers refer to `cf35377` with CRLF-normalised files. Evidence IDs (E-nn) are in
[EVIDENCE_INDEX.csv](EVIDENCE_INDEX.csv).

## Release and QA

### V5-REL-02 — Artifact provenance is incomplete (P1, CONFIRMED process gap)
- Evidence: EAS build `65fb32ed` (1.3.2, versionCode 9) was created at 18:15:04Z; CI run 46174774433 for the same commit
  started at 18:14:37Z and finished about 18:15:44Z (E-06, E-08). The build happened to be green, but the order was
  not enforced. No APK sha256 is recorded for builds 7, 8 or 9 (E-20). `app.config.ts:58-64` falls back to
  `"unknown"` without failing.
- Fix: in `docs/RELEASE.md`, require the CI run id and its success before `eas build`; record sha256 after download.
  In `app.config.ts`, throw when `EAS_BUILD_PROFILE === "production-apk"` and the commit resolves to `unknown`
  (EAS sets the profile on the worker). Keep `requireCommit: true`.
- Tests: `tests/release-config.test.ts` case for the fail-closed rule (profile set, no commit → throws; preview → allowed).
- Rollback: revert the guard; it touches config evaluation only.

### V5-QA-01 — Browser map tests are not an explicit gate (P2, PARTIAL)
- Evidence: `tests/map3d-runtime.test.ts` uses `describe.skipIf(!executablePath)`. CI ran it (10 passed, E-06) because
  the Ubuntu runner ships Chrome; on the PC it skipped all 10 (E-04). If the runner image drops Chrome the suite
  silently skips and CI stays green.
- Fix: CI sets `NEXORA_REQUIRE_BROWSER=1`; the test fails instead of skipping when that is set and no browser is
  found. Locally the skip remains but is reported. No new download step is needed while the runner has Chrome.

### V5-QA-02 — Local Windows test failures (P3, REPRODUCED)
- `tests/nexora-nearby-anchor.test.ts:271-274` slices the hook source on `"\n  }\n"`; with `core.autocrlf=true` the
  file has CRLF, `indexOf` returns −1 and the slice runs to the end of the file, so `not.toMatch(/setBusy\(/)` fails.
  Fix: normalise `\r\n` to `\n` in the `read()` helper.
- `tests/server-routes.test.ts:91` `afterAll` timed out at 10 s in the full parallel run and passed alone (58/58, E-05).
  Likely keep-alive sockets holding `server.close()`. Fix: `closeAllConnections()` before `close()`, or a longer hook
  timeout for this file.

### V5-OPS-01 — CI hygiene (P3, CONFIRMED)
- CI warns that `actions/checkout@v4`, `actions/setup-node@v4` and `pnpm/action-setup@v4` target Node 20 (forced to 24),
  and lint reports one warning: `components/nexora/JourneyMap.tsx:246` missing `handle` dependency.
- Fix: bump the actions to their current majors; resolve or justify the hook dependency (WS-O owns JourneyMap, so the
  lint fix goes to WS-O; WS-L owns the workflow).

## Places

### V5-POI-01 — One attribution for two collections (P2, CONFIRMED CODE DEFECT)
- `hooks/use-nexora.ts:233` declares one `placesAttribution`; category browse writes it at line 496 and the
  asynchronous highlights at line 545. `components/nexora/Panels.tsx:646` renders it under the browse list. When
  browse gets Overpass and highlights fall back to LocationIQ (or the reverse), whichever reply lands last relabels
  the visible list.
- Fix: keep attribution with each collection (`browse: {places, attribution, status}`, `highlights: {places, attribution}`),
  set list and credit in one state update, show each collection's own credit. Do not persist provider fields with
  saved places.
- Tests: new `tests/nexora-places-attribution.test.ts` with two deferred replies from different providers resolved in
  both orders; assert each collection's credit.

### V5-POI-02 — Provider quota per process (P2, RISK, deployment dependent)
- `server/nexora/geocoder.ts:288-296` says budgets live in memory and reset on restart. Render free runs one instance
  that sleeps after 15 idle minutes, so every wake-up starts a fresh daily budget. With one instance there is no
  cross-instance double counting; the exposure is restarts within a UTC day.
- Recommendation: do not add a database now. Set `NEXORA_PLACES_FALLBACK_DAILY_BUDGET` and the search budget to a
  fraction of the LocationIQ plan allowance that tolerates a handful of restarts per day (owner supplies the allowance),
  document it in `render.yaml`, and log budget exhaustion. Revisit a durable counter only if a second instance or a paid
  plan appears.
- Tests (mocks only): restart resets counters (documented behaviour), UTC rollover, parallel search + fallback share one
  key's budget, abort before dispatch releases the reservation.

## Offline

### V5-OFF-01 — Shell refresh is not transactional (P1, CONFIRMED CODE DEFECT)
- `lib/offline-pack.ts:91-118`: `downloadShell()` writes straight into the live `shellDir(id)`. Fetches complete
  first, but the write loop deletes and recreates each file in turn. An exception or process kill mid-loop leaves a
  mix of old and new files, or a missing `map.html`. `hooks/use-offline-regions.ts:127-146` runs this refresh in the
  background at start and swallows errors, so the user sees nothing until the offline map fails to load.
- Fix: write into a sibling `shell.next/`, check that `map.html` contains `nexoraTileLayer` and every
  `OFFLINE_SHELL_ASSETS` file exists and is non-empty, then rename `shell` → `shell.prev`, `shell.next` → `shell`,
  delete `shell.prev`. On launch, if `shell` is missing and `shell.prev` exists, restore it. The pack install path
  (`downloadShellInto(new Directory(staging, "shell"))`, line 220) already stages and is fine.
- Tests: inject a `File.create`/`writeSync` failure at each step and a failure between the renames; assert the old
  shell is intact and `loadOfflineMapHtml` still works; next-launch recovery from `shell.prev`.

### V5-OFF-02 — Synchronous hash on cold server cache (P3, measured locally)
- `server/nexora/offline.ts:28-40` hashes with `openSync`/`readSync` on the request path when the cache misses.
  Local bench (Windows, Node 26, warm file cache, 3 runs): 50 MB in 17–18 ms, 250 MB in 86–87 ms (E-13). The London
  pack is 56 MB. On Render's shared CPU this is likely several times slower but still a one-off per process start.
- Recommendation: hash once at startup (or first request) through an async stream with single-flight, so concurrent
  catalogue calls wait on one promise and the event loop is not blocked. Do not weaken the check. Priority lowered to
  P3 on the measured numbers; re-measure on Render before spending more.

### V5-OFF-03 — Download/delete/open races (P2, RISK with code support)
- `hooks/use-offline-regions.ts:74-89` `openMapPack` awaits `loadOfflineMapHtml` and then publishes `mapPack` without
  checking that the region is still wanted; `loadSearchIndex` likewise. `deleteRegion` (209-219) closes the reader and
  removes files at once. A pending open or index load for the deleted region (or for a region the user switched away
  from) can publish a reader over removed files or re-add a stale index.
- Fix: a module-level generation counter per region (and one for the active map pack); every async continuation checks
  it before `set()` or `indexes.set()`. `deleteRegion` bumps it before removing files.
- Tests: deferred `loadOfflineMapHtml`/`loadSearchIndex` resolved after delete and after a switch to another region;
  delete during download leaves no files and `mapPack === null`.

## Map

### GEO-003 residual — Leaflet fallback uses the OSM tile server (P1 → partial)
- Online 2D and 3D now use OpenFreeMap through MapLibre (`server/nexora/map3d-document.ts:5`). The Leaflet page
  (`server/nexora/map-document.ts:42`) still loads `tile.openstreetmap.org` when no offline pack defines
  `nexoraTileLayer`, which happens online on devices without WebGL or after a 3D failure.
- Options: (a) keep it as a rare fallback with the OSMF-required attribution and a valid User-Agent, documented as an
  accepted risk; (b) render OpenFreeMap vector tiles in Leaflet with the vendored protomaps-leaflet (schema mismatch
  needs a style mapping, so measure first); (c) a raster tile provider whose terms allow app use. Recommend (a) now
  with usage logging, (b) as a spike.

### V5-MAP-01 — Map lifecycle edge cases (P2, RISK/HYPOTHESIS)
- `components/nexora/JourneyMap.tsx:94-170`: the WebView key includes the attempt counter (line 116), which remounts on
  retry, but bridge messages carry no page generation, so a `ready`/`no3d` from a page that is being replaced can still
  arrive during the swap. Not reproduced.
- Fix only if a test reproduces it: add a `page` id to the injected payload, echo it in messages, ignore mismatches.

### V5-UX-02 — About line and user agent say v0.1 (P2, CONFIRMED, seen on 1.3.2)
- `components/nexora/NexoraApp.tsx:1517` hard-codes "Original London planning preview · v0.1";
  `components/nexora/JourneyMap.tsx:278` sends `NEXORA-Maps/0.1 (private planning preview)`.
- Fix: build the subtitle from `Constants.expoConfig?.version` and the short commit (already read in `Panels.tsx:1538`);
  use the same version in the user agent. Screens test asserts no "v0.1".

## Guidance

### V5-NAV-01 — Device validation of live guidance (P1, BLOCKED on device)
- No physical-phone run on any 1.3.x build. On the emulator, mock GPS did not reach the fused location provider
  (SDK58-4 partial; tester report E-09), so emulator results cannot stand in for LG rows.
- Next step: physical Android phone as a passenger, or emulator with Google Play location services and
  `adb emu geo fix` / the Extended controls route player started after the app requests updates. Record build id,
  commit, sha256, device, fixture, expected and actual per row.
- Code review found no new defect in `hooks/use-live-guidance.ts` or `shared/nexora/guidance.ts` since V4; GEO-001
  (loop jump) and BUG-007 (reroute) stay open until GPX replays pass.

## Architecture notes

- File sizes grew: `Panels.tsx` 2115, `NexoraApp.tsx` 1769, `use-nexora.ts` 1350 lines (DEBT-003). Packets are scoped so
  only one packet edits each of these files.
- `lib/nexora-controllers.ts` (468 lines, new in WS-H) is the right seam for further extraction; it is tested without
  React.
- `package.json` is still `app-template` 1.0.0 (DEBT-005/V5-ARCH-01). Harmless for an internal APK; do not change the
  Android package or scheme without a migration plan.
- Security posture is unchanged from V4: CORS, CSP, origin-checked map messages, bounded provider queues and rate limits
  are covered by tests that pass in CI. `.env` is ignored and not tracked (E-21).
