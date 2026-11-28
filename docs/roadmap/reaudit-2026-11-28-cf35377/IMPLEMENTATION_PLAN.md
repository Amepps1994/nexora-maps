# V5 implementation plan

Five packets with disjoint file ownership, so they can run in parallel threads and merge without conflicts.
Each packet: write the failing test first, then the fix, then `tsc --noEmit` and the full vitest run, then a PR into
`main` whose CI `verify` check is green. No packet bumps `version`; the release PR does that once.

## Ownership table

| File | Packet |
|---|---|
| `.github/workflows/ci.yml` | WS-L |
| `app.config.ts`, `eas.json` | WS-L |
| `docs/RELEASE.md`, `docs/DEVICE_TEST_PLAN.md`, `docs/FEATURE_MANIFEST.json`, `docs/evidence/` | WS-L |
| `tests/map3d-runtime.test.ts`, `tests/nexora-nearby-anchor.test.ts`, `tests/server-routes.test.ts`, `tests/release-config.test.ts` | WS-L |
| `hooks/use-nexora.ts`, `components/nexora/Panels.tsx` | WS-M |
| `server/nexora/geocoder.ts`, `render.yaml`, `tests/nexora-geocoder.test.ts` | WS-M |
| `tests/nexora-places-attribution.test.ts` (new) | WS-M |
| `lib/offline-pack.ts`, `lib/offline-pack.web.ts`, `hooks/use-offline-regions.ts`, `server/nexora/offline.ts`, `shared/nexora/offline.ts`, `tests/nexora-offline.test.ts` | WS-N |
| `components/nexora/NexoraApp.tsx`, `components/nexora/JourneyMap.tsx`, `server/nexora/map-document.ts`, `server/nexora/map3d-document.ts`, `tests/nexora-map-document.test.ts`, `tests/nexora-screens.test.ts` | WS-O |
| new docs under `docs/roadmap/` | WS-P |

If a packet needs a file it does not own, it says so in its PR and the owner packet makes the change.
`tests/map3d-runtime.test.ts` belongs to WS-L for the gate only; WS-O adds new map runtime cases in a new file
(`tests/map-lifecycle-runtime.test.ts`) instead of editing it.

## WS-L — release, QA and docs (0.8–1.5 days)

1. V5-QA-02: normalise CRLF in the `read()` helper of `tests/nexora-nearby-anchor.test.ts`; make
   `tests/server-routes.test.ts` close keep-alive connections in `afterAll`. Done when the full vitest run passes twice
   on the PC (Node 26, Windows).
2. V5-QA-01: CI env `NEXORA_REQUIRE_BROWSER=1`; `map3d-runtime` throws when it is set and no browser is found.
3. V5-REL-02: `app.config.ts` fails when the EAS profile is `production-apk` and the commit is `unknown`;
   `tests/release-config.test.ts` covers it. `docs/RELEASE.md`: wait for green CI on the exact commit
   (`gh run list --commit <sha>`), then build; record sha256 and CI run id.
4. V5-OPS-01: bump `actions/checkout`, `actions/setup-node`, `pnpm/action-setup` to current majors.
5. DOC-003: add builds 7, 8, 9 to "Builds under test" in `docs/DEVICE_TEST_PLAN.md` with commit, version code and
   the 1.3.2 emulator results relayed by the tester (SDK58-1/2/3 pass, SDK58-4 partial, SDK58-5 not run); mark
   1.3.0 "Next combined APK" row as built.

## WS-M — places (0.6–1.2 days)

1. V5-POI-01: failing test first in `tests/nexora-places-attribution.test.ts`, driving the controller or hook with two
   deferred replies from different providers. Then split `placesAttribution` into per-collection state in
   `hooks/use-nexora.ts` and render each credit in `Panels.tsx`. Keep the hook's public names compatible where
   `NexoraApp.tsx` reads them (check with grep; WS-O owns that file).
2. V5-POI-02: document the restart behaviour and a conservative default budget in `render.yaml` comments and the
   `geocoder.ts` header; add mock tests for UTC rollover and abort-before-dispatch release if missing. No database.

## WS-N — offline reliability (1–2 days)

1. V5-OFF-01: staged shell refresh with validation, swap and `shell.prev` recovery in `lib/offline-pack.ts`;
   tests with injected failures at each write and rename in `tests/nexora-offline.test.ts`.
2. V5-OFF-03: per-region generation guard in `hooks/use-offline-regions.ts` for `openMapPack`, `loadSearchIndex`
   and `deleteRegion`; tests with deferred loaders.
3. V5-OFF-02 (optional, if time): async streamed hash with single-flight in `server/nexora/offline.ts`; keep the
   path/size/mtime cache. Existing hash-mismatch tests must still pass.

## WS-O — map and identity copy (0.6–1.5 days)

1. V5-UX-02: About subtitle from `Constants.expoConfig?.version` + short commit in `NexoraApp.tsx`; WebView user
   agent from the same version in `JourneyMap.tsx`; screens test asserts no "v0.1".
2. V5-OPS-01 lint part: fix or justify `JourneyMap.tsx:246` exhaustive-deps warning.
3. GEO-003 residual: keep the Leaflet online fallback, make sure it sends a proper User-Agent and the OSM credit, and
   document the accepted risk in `server/nexora/map-document.ts`; spike notes for protomaps-leaflet with OpenFreeMap.
4. V5-MAP-01: only if a new runtime test in `tests/map-lifecycle-runtime.test.ts` reproduces a stale message, add a
   page id to messages.

## WS-P — product discovery (docs only, after the release)

Specs for V4-FEAT-01 (search this area), V4-FEAT-02 (place details), FEAT-003 (recents), V4-FEAT-03 (camera
preferences), V5-FEAT-06 (journey friction) as described in [FEATURE_BACKLOG.md](FEATURE_BACKLOG.md). No code until the
release gates pass.

## Merge order and the build

1. WS-L (test fixes first, so every later PR gets a reliable local run and an explicit browser gate).
2. WS-N (independent files).
3. WS-M.
4. WS-O.
5. Release PR: `version` 1.3.2 → 1.4.0 in `app.config.ts`, a "Builds under test" placeholder row.
6. Update the PC folder (`git fetch origin && git merge --ff-only origin/main` on `main`), confirm a clean tree and
   green CI on that commit, then, with Andrew's typed approval,
   `npx.cmd eas-cli build -p android --profile production-apk --non-interactive --no-wait`.

## Rollback

Every packet is a single squash commit and can be reverted alone. The APK rolls back by reinstalling build 9
(`adb install -r -d`), as in `docs/RELEASE.md` §3. Offline shell changes keep reading the existing `shell/` layout, so
an older APK still opens packs written by the new one.
