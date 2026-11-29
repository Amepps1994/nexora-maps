# Audit findings, 29 November 2026 (chronological, baseline `9fe36ca`)

These are observations made while writing the addendum. They are kept apart from the work queue in
[BACKLOG.csv](BACKLOG.csv); each one names the backlog item it feeds. "Static" means read from source or from the
owner's APK inspection, never executed.

| # | Finding | Kind | Evidence | Feeds |
|---|---|---|---|---|
| F-01 | The three post-V6 follow-ups are implemented and merged in order #45 → #47 → #46, then released as 1.5.1 in #48. Each PR had a green CI run before merge; CI on `9fe36ca` itself is green. | history + CI | E-01, E-02 | Credit kept; not reopened |
| F-02 | Current CI on `9fe36ca`: 883 tests in 34 files pass, 0 skipped, including all 15 browser checks (12 MapLibre runtime + 3 map lifecycle). The 854/32 figure belongs to `af4f01f` and is historical. | CI | E-02, E-15 | V6-QA-01 |
| F-03 | The CI lint step printed no warnings at `9fe36ca`. The historical "expanded lint" findings were not re-run here (no local install), so they are neither confirmed nor cleared. | CI | E-02 | V6-QA-01 |
| F-04 | The privacy panel still has the old endpoint-only wording: "Test routing sends only the requested endpoints to OSRM". It omits waypoints/stops, LocationIQ search text, Overpass/LocationIQ nearby coordinates, OpenFreeMap tiles, TfL and the NEXORA backend itself. | static source | E-09, E-10 | V6-PRIV-01 |
| F-05 | `app.config.ts` sets no `allowBackup`, `fullBackupContent` or `dataExtractionRules`; the packaged manifest has `allowBackup=true` (owner). Guest data (home/work, saved places, trips) would be eligible for Android backup by default. | static source + owner | E-06, E-08 | V6-PRIV-02 |
| F-06 | The VIEW intent filter uses the Manus-derived scheme with `host: "*"` and `autoVerify: true`. `autoVerify` has no effect for a custom scheme; this is not an HTTPS App Link. With `app/oauth` gone, the routes it can open are `(tabs)` and the DEV_TOOLS-gated `dev/theme-lab`. | static source | E-08, E-12 | V6-PRIV-02, V5-ARCH-01 |
| F-07 | SYSTEM_ALERT_WINDOW, boot-completed and biometric permissions are not declared by app.config.ts, so they are merged from dependencies. Which dependency, and whether any code path needs them, is unknown until a merged-manifest report is produced from a build. | static source + owner | E-06, E-08 | V6-PRIV-02 |
| F-08 | The car overview cache memoises by geometry array identity. No in-place mutation of route geometry was found in authored code, so the immutable-geometry assumption holds statically. | static source | E-11 | POSTV6-CAR-01 (kept closed) |
| F-09 | DEVICE_TEST_PLAN still lists 1.4.0 and 1.5.0 as "Not built yet"; build 11 (1.5.0) is recorded only in open PR #44, and there is no row for 1.5.1 (build 12) with its sha256, signer and CI run. | docs | E-13 | V6-REL-01, QA-004 |
| F-10 | The places quota is still process-local; a Render restart resets the daily budget. | static source (render.yaml / WS-M doc) | reconciliation row V5-POI-02 | V5-POI-02, V6-PROV-01 |
| F-11 | All hosted providers in use are community or free tiers with no SLA (FOSSGIS routing, Overpass instances, OpenFreeMap, OSM tiles fallback, LocationIQ free). | static source | E-10 | V6-PROV-01 |
| F-12 | No reduce-motion handling was found in `components/`, `hooks/` or `lib/`. | static grep | — | V6-A11Y-01 |

Not found / not checked: the deployed Render commit; any device result on build 11 or 12; the merged Android
manifest; iOS anything; provider terms at today's date.
