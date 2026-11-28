# V5 roadmap reconciliation (05eeaca → cf35377)

Generated from [PRIORITISED_BACKLOG.csv](PRIORITISED_BACKLOG.csv); every V4 row is kept by its canonical ID.
Status vocabulary: verified-fixed, implemented-pending (code + tests, validation pending), partial, open, blocked,
owner-check, proposal, alias. V4's `implemented-unverified` is renamed `implemented-pending`.

## Counts

- Rows: 119 (102 carried from V4, 17 new in V5).
- All rows by status: partial 15, owner-check 6, open 29, blocked 2, implemented-pending 22, proposal 13, alias 4, verified-fixed 28.
- V4 rows whose status changed (excluding the rename): 24; renamed only: 12; unchanged: 66.
- Aliases: V4-REL-02 → DEBT-005, V5-REL-01 → QA-004, V5-REL-03 → V4-REL-03, V5-ARCH-01 → DEBT-005, V5-UX-01 → A11Y-001.

## V4 rows with a new status

| ID | Priority | V4 status | V5 status | Evidence | Packet |
|---|---|---|---|---|---|
| QA-004 | P0 | open | **partial** | EAS 65fb32ed (1.3.2/9, cf35377); emulator SDK58-1/2/3 + N-1 pass (tester report 28 Nov); LG-1..9 DHU TalkBack not run | WS-L |
| BUG-009 | P1 | open | **partial** | nearby-on-launch passed on 1.3.2 emulator (tester report); fresh-install onboarding row R-3 not run | – |
| GEO-003 | P1 | open | **partial** | 75effad: online 2D/3D use OpenFreeMap (server/nexora/map3d-document.ts:5); Leaflet no-WebGL fallback still uses tile.openstreetmap.org (server/nexora/map-document.ts:42) | WS-O |
| V4-MAP-01 | P1 | open | **implemented-pending** | map3d-document.ts:149; tests/map3d-runtime.test.ts ran in CI 46174774433 (10 pass); M-1 device not run | – |
| V4-MAP-02 | P1 | open | **implemented-pending** | map3d-document.ts:68-69,124,144-145; runtime tests pass in CI | – |
| V4-MAP-03 | P1 | open | **implemented-pending** | shared/nexora/map-view.ts matched-segment heading; tests/nexora-map-view.test.ts pass | – |
| V4-MAP-04 | P1 | open | **implemented-pending** | map3d-document.ts:61,74,86 (style deadline per load, webglcontextlost -> no3d); runtime tests pass in CI | – |
| V4-NAV-01 | P1 | open | **implemented-pending** | lib/nexora-controllers.ts:451 START_NEAR_M=200, startCheck; tests/nexora-live-start.test.ts pass; S-1 not run | – |
| V4-POI-08 | P1 | open | **implemented-pending** | bd691a0 + 58a146b; tests/nexora-nearby-anchor.test.ts; emulator nearby-on-launch pass on 1.3.2 | – |
| V4-POI-05 | P2 | open | **partial** | attribution shown (Panels.tsx:646) but shared between browse and highlights -> V5-POI-01 | WS-M |
| GEO-002 | P2 | open | **implemented-pending** | c80c980: lib/offline-pack.ts staging + sha256OfFile; tests/nexora-offline.test.ts pass; SDK58-3 offline download passed on emulator; interrupt test not run | – |
| V4-MAP-05 | P2 | open | **implemented-pending** | components/nexora/JourneyMap.tsx:160-169 reloadTimer cleared on mode change and ready; no device run (M-5) | – |
| V4-POI-06 | P2 | open | **implemented-pending** | hooks/use-nexora.ts:483-501 browseStatus loading/empty/error/no-location; N-2/N-4 not run | – |
| V4-POI-07 | P2 | open | **implemented-pending** | use-nexora.ts nearbyBusy + cancelNearby; test passes on CI, fails on Windows CRLF checkout (V5-QA-02) | – |
| DOC-002 | P3 | open | **partial** | test-output moved to docs/evidence/ (a98c5cb); other dated logs still at docs/ root | – |
| OPS-008 | P3 | open | **partial** | server-lifecycle tests now pass on Windows; new local failures in V5-QA-02 | WS-L |
| V4-POI-01 | P1 | open | **verified-fixed** | server/nexora/places.ts:5-7,155; tests/nexora-places.test.ts pass locally and CI | – |
| V4-POI-03 | P1 | open | **verified-fixed** | places.ts:179-183,331 single-flight; geocoder.ts:296 sharedProviderBudget; durability residual V5-POI-02 | – |
| V4-REL-04 | P1 | open | **verified-fixed** | EAS builds 72e9ab07 (e1c7a98), 402580a6 (58a146b), 65fb32ed (cf35377) all record gitCommitHash; eas.json requireCommit; residual in V5-REL-02 | – |
| V4-POI-02 | P2 | open | **verified-fixed** | shared/nexora/places.ts:203-215 SAME_PLACE_M=75 dedupeEntries; tests pass | – |
| V4-POI-04 | P2 | open | **verified-fixed** | 34ccf7f radius filtering; tests/nexora-places.test.ts pass | – |
| GEO-007 | P3 | open | **verified-fixed** | server/nexora/offline.ts:103-112 version-matched immutable caching; tests pass | – |
| V4-OPS-09 | P3 | open | **verified-fixed** | render.yaml:13-17 documents places knobs | – |
| V4-PRIV-04 | P3 | open | **verified-fixed** | lib/nexora-controllers.ts:230-231 toFixed(3) | – |

## New V5 rows

| ID | Priority | Status | Title | Packet |
|---|---|---|---|---|
| V5-OFF-01 | P1 | open | Offline shell refresh rewrites files in place: a failure mid-loop leaves a mixed or missing shell | WS-N |
| V5-REL-02 | P1 | open | Artifact provenance: APK sha256 not recorded, build may start before CI is green, 'unknown' commit not fail-closed | WS-L |
| V5-NAV-01 | P1 | blocked | Live guidance correctness on device (reroute loops, low-speed heading, arrival, notifications) | 1 |
| V5-MAP-01 | P2 | open | Map lifecycle edge cases: stale ready/no3d from an old page, style failure after ready, offline->online recovery | 2 |
| V5-OFF-03 | P2 | open | Download/delete/open races: openMapPack has no generation guard | 2 |
| V5-POI-01 | P2 | open | Places attribution shared by category browse and highlights: a late reply relabels the visible list | WS-M |
| V5-POI-02 | P2 | open | Provider quota is per process: Render restart resets the LocationIQ daily budget | WS-M |
| V5-UX-02 | P2 | open | Settings > About says 'Original London planning preview · v0.1'; WebView user agent says 0.1 | 1 |
| V5-QA-01 | P2 | partial | Map browser runtime tests run in CI only implicitly (runner's Chrome); skipped elsewhere without failing | 0 |
| V5-OFF-02 | P3 | open | Synchronous pack hash on a cold server cache blocks the event loop | WS-N |
| V5-OPS-01 | P3 | open | CI hygiene: Node 20 action deprecation and one exhaustive-deps lint warning | 0 |
| V5-QA-02 | P3 | open | Local Windows test failures: CRLF-sensitive source test and flaky server-routes afterAll timeout | 0 |
| V5-FEAT-06 | P3 | proposal | Journey planner friction discovery (stop dwell time, share itinerary, route preference persistence) | 3 |
| V5-REL-01 | P0 | alias | Alias of QA-004 for the 1.3.2 build: full device rows on build 9 | – |
| V5-REL-03 | P1 | alias | Alias of V4-REL-03: safe source-archive procedure | – |
| V5-ARCH-01 | P2 | alias | Alias of DEBT-005: package metadata vs release identity | – |
| V5-UX-01 | P2 | alias | Accessibility umbrella: reconcile A11Y-001..006, UX-008, FEAT-001 in one TalkBack session | – |

## V4 rows re-checked, status unchanged

| ID | Priority | Status | Note |
|---|---|---|---|
| V4-REL-01 | P0 | owner-check | components/nexora/Panels.tsx:1300 'Not yet validated for road use' notice exists; owner decision on default-live not recorded |
| DEBT-005 | P1 | owner-check | package.json:2-3 still app-template 1.0.0; app.config.ts 1.3.2; alias V5-ARCH-01 |
| DOC-003 | P1 | partial | docs/DEVICE_TEST_PLAN.md:33-39 still says 1.3.0 'Not built yet'; builds 7/8/9 not recorded |
| QA-002 | P1 | partial | controller tests added (lib/nexora-controllers.ts); no renderHook/component tests |
| SEC-013 | P1 | owner-check | unchanged; owner task |
| V4-REL-03 | P1 | owner-check | .gitignore:71 ignores .env; git ls-files lists only .env.example; archive rotation is owner task |
| BUG-001 | P1 | implemented-pending | no cold-Render device run on 1.3.x |
| BUG-010 | P1 | implemented-pending | DHU not run on 1.3.2 |
| A11Y-001 | P2 | open | unchanged since V4: components/nexora/NexoraApp.tsx |
| A11Y-003 | P2 | open | unchanged since V4: components/nexora/*.tsx |
| A11Y-004 | P2 | open | unchanged since V4: components/nexora/*.tsx (8 fontSize 9/10 uses) |
| A11Y-005 | P2 | open | unchanged since V4: components/nexora/Panels.tsx;components/nexora/NexoraApp.tsx |
| BUG-007 | P2 | open | unchanged since V4: shared/nexora/reroute.ts;hooks/use-live-guidance.ts:156-200 |
| BUG-008 | P2 | open | unchanged since V4: components/nexora/screen-logic.ts |
| DEBT-003 | P2 | open | Panels.tsx 2115, NexoraApp.tsx 1769, use-nexora.ts 1350 lines (grew since V4) |
| FEAT-001 | P2 | open | unchanged since V4: components/nexora/Panels.tsx |
| GEO-001 | P2 | open | unchanged since V4: shared/nexora/guidance.ts:120-145 |
| PERF-001 | P2 | open | unchanged since V4: components/nexora/JourneyMap.tsx:209-236;components/nexora/NexoraApp.tsx:98-112 |
| UX-002 | P2 | open | unchanged since V4: components/nexora/NexoraApp.tsx:1318,1339;components/nexora/Panels.tsx:1473 |
| A11Y-002 | P2 | partial | unchanged since V4: components/nexora/Panels.tsx (4 accessibilityState uses) |
| DEBT-002 | P2 | partial | unchanged since V4: lib/nexora-api-core.ts;hooks/use-nexora.ts:394-404,513-514 |
| QA-001 | P2 | partial | gh api branches/main/protection: contexts=[verify], enforce_admins=false; Render after-CI setting unverified |
| SEC-005 | P2 | partial | unchanged since V4: server/_core/app.ts:76;render.yaml (NEXORA_TRUST_PROXY=1) |
| SEC-011 | P2 | partial | per-key budget shared within one process; resets on restart (geocoder.ts:288) -> V5-POI-02 |
| FEAT-007 | P2 | blocked | unchanged since V4: hooks/use-live-guidance.ts;app.config.ts |
| A11Y-006 | P2 | implemented-pending | unchanged since V4: components/nexora/screen-logic.ts;tests/nexora-screens.test.ts |
| BUG-012 | P2 | implemented-pending | unchanged since V4: server/nexora/route-mapper.ts;shared/nexora/maneuver.ts;tests/nexora-route-mapper.test.ts |
| BUG-013 | P2 | implemented-pending | unchanged since V4: lib/nexora-api-core.ts;tests/nexora-client-api.test.ts |
| PRIV-001 | P2 | implemented-pending | aapt not run on 1.3.2 APK |
| V4-FEAT-01 | P2 | proposal | unchanged since V4: server/nexora/map-document.ts;server/nexora/map3d-document.ts;hooks/use-nexora.ts:393 |
| V4-FEAT-02 | P2 | proposal | unchanged since V4: shared/nexora/places.ts:168-203;components/nexora/Panels.tsx |
| DEBT-007 | P3 | open | unchanged since V4: components/nexora/JourneyMap.tsx;server/nexora/route-mapper.ts |
| GEO-006 | P3 | open | unchanged since V4: shared/nexora/traffic.ts |
| PERF-003 | P3 | open | unchanged since V4: server/nexora/offline.ts |
| PRIV-003 | P3 | open | unchanged since V4: server/nexora/routes.ts:610-611;hooks/use-nexora.ts:507-508 |
| QA-005 | P3 | open | unchanged since V4: tests/* |
| UX-006 | P3 | open | unchanged since V4: components/nexora/NexoraApp.tsx |
| UX-008 | P3 | open | unchanged since V4: hooks/use-nexora.ts:68,89 |
| UX-011 | P3 | open | unchanged since V4: hooks/use-nexora.ts:740-743 |
| DEBT-006 | P3 | partial | unchanged since V4: components/nexora/ui.tsx (new tokens);components/nexora/*.tsx |
| DEBT-009 | P3 | owner-check | unchanged since V4: wip/local-snap@9891fcc |
| OPS-005 | P3 | owner-check | unchanged since V4: render.yaml (buildCommand --prod=false) |
| BUG-014 | P3 | implemented-pending | unchanged since V4: hooks/use-nexora.ts (unmount publishes idle) |
| UX-001 | P3 | implemented-pending | unchanged since V4: server/nexora/map-document.ts;server/nexora/map3d-document.ts:62-69 |
| UX-005 | P3 | implemented-pending | unchanged since V4: components/nexora/NexoraApp.tsx;tests/nexora-screens.test.ts |
| UX-007 | P3 | implemented-pending | unchanged since V4: components/nexora/NexoraApp.tsx (9e1166f) |
| UX-009 | P3 | implemented-pending | unchanged since V4: components/nexora/Panels.tsx;tests/nexora-screens.test.ts |
| UX-010 | P3 | implemented-pending | unchanged since V4: lib/car/lock-screen-guidance.ts;tests/nexora-screens.test.ts |
| FEAT-002 | P3 | proposal | unchanged since V4: server/nexora/route-mapper.ts |
| FEAT-003 | P3 | proposal | unchanged since V4: components/nexora/Panels.tsx;hooks/use-nexora.ts |
| FEAT-004 | P3 | proposal | unchanged since V4: server/nexora/geocoder.ts |
| FEAT-006 | P3 | proposal | unchanged since V4: scripts/offline-region.mjs;server/nexora/offline.ts |
| FEAT-008 | P3 | proposal | unchanged since V4: server/nexora/routes.ts |
| I18N-001 | P3 | proposal | unchanged since V4: components/nexora/*.tsx |
| PRIV-002 | P3 | proposal | unchanged since V4: hooks/use-nexora.ts:189-226 |
| V4-FEAT-03 | P3 | proposal | unchanged since V4: server/nexora/map3d-document.ts |
| V4-FEAT-04 | P3 | proposal | unchanged since V4: shared/nexora/domain.ts;components/nexora/Panels.tsx |
| V4-FEAT-05 | P3 | proposal | unchanged since V4: lib/offline-pack.ts;components/nexora/Panels.tsx |
| BUG-006 | P3 | verified-fixed | unchanged since V4: lib/nexora-controllers.ts;tests/nexora-client-controllers.test.ts |
| BUG-011 | P3 | verified-fixed | unchanged since V4: shared/nexora/session.ts;tests/nexora-session.test.ts |
| BUG-015 | P3 | verified-fixed | unchanged since V4: server/nexora/traffic.ts;tests/nexora-traffic.test.ts |
| DEBT-001 | P3 | verified-fixed | unchanged since V4: components/ (hello-wave, parallax removed) |
| FEAT-005 | P3 | verified-fixed | unchanged since V4: lib/dev-tools.ts |
| GEO-004 | P3 | verified-fixed | unchanged since V4: server/nexora/routes.ts:35 |
| OPS-001 | P3 | verified-fixed | unchanged since V4: render.yaml (healthCheckPath /api/health) |
| OPS-002 | P3 | verified-fixed | server-lifecycle tests pass on CI and now on Windows |
| OPS-006 | P3 | verified-fixed | unchanged since V4: server/_core/app.ts:38-58 |
| OPS-007 | P3 | verified-fixed | unchanged since V4: server/nexora/routes.ts:367;server/nexora/places.ts:287-313 |
| PERF-004 | P3 | verified-fixed | unchanged since V4: server/nexora/traffic.ts;tests/nexora-traffic.test.ts |
| QA-003 | P3 | verified-fixed | unchanged since V4: tests/server-routes.test.ts |
| QA-006 | P3 | verified-fixed | unchanged since V4: tests/server-routes.test.ts;tests/nexora-car-guidance.test.ts |
| SEC-002 | P3 | verified-fixed | unchanged since V4: app/_layout.tsx;tests/release-config.test.ts |
| SEC-006 | P3 | verified-fixed | unchanged since V4: server/nexora/map-document.ts;server/nexora/map3d-document.ts:131;tests/nexora-map-document.test.ts |
| SEC-007 | P3 | verified-fixed | server-routes tests pass (CI 722/722) |
| SEC-008 | P3 | verified-fixed | unchanged since V4: server/_core/app.ts:30;server/nexora/routes.ts:719-741;server/nexora/map3d-document.ts:150-170 |
| SEC-012 | P3 | verified-fixed | unchanged since V4: server/_core/cors.ts;tests/cors.test.ts |
| UX-003 | P3 | verified-fixed | app.config.ts:73 version 1.3.2; bumped each release |
| UX-004 | P3 | verified-fixed | unchanged since V4: lib/dev-tools.ts:8;tests/nexora-live-start.test.ts |
