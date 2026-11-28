# V5 audit delta (05eeaca → cf35377)

Counts are computed from [PRIORITISED_BACKLOG.csv](PRIORITISED_BACKLOG.csv), not estimated.

- **New:** 17 V5 rows (13 real, 4 aliases): V5-OFF-01, V5-REL-02, V5-NAV-01, V5-MAP-01, V5-OFF-03, V5-POI-01, V5-POI-02, V5-UX-02, V5-QA-01, V5-OFF-02, V5-OPS-01, V5-QA-02, V5-FEAT-06, V5-REL-01, V5-REL-03, V5-ARCH-01, V5-UX-01.
- **Now verified fixed (8):** V4-POI-01, V4-POI-03, V4-REL-04, V4-POI-02, V4-POI-04, GEO-007, V4-OPS-09, V4-PRIV-04.
- **Implemented, validation pending (10):** V4-MAP-01, V4-MAP-02, V4-MAP-03, V4-MAP-04, V4-NAV-01, V4-POI-08, GEO-002, V4-MAP-05, V4-POI-06, V4-POI-07.
- **Moved to partial (6):** QA-004, BUG-009, GEO-003, V4-POI-05, DOC-002, OPS-008.
- **Other status changes:** none.
- **Regressed:** none in code. New local-only test failures on Windows (V5-QA-02) are not product regressions; CI passes 722/722.
- **Priority changes:** QA-004 stays P0 (now partial); V5-OFF-02 set to P3 on measured numbers (prompt said P1/P2).
- **Deferred:** all feature proposals stay behind the release gates.
- **Unknown:** Render deployed commit and health, LocationIQ allowance, APK sha256, physical-device results.

Active rows (not verified-fixed or alias): 87; by priority P0 2, P1 18, P2 34, P3 33. V4 had 82 active rows.
