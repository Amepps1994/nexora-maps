# NEXORA Maps — V5 master roadmap

Audited commit: `cf3537777b3f4f7a879244cc4c6118bbaf6727cc` on `main` (app 1.3.2, Expo SDK 58), 28 November 2026.
Compared with: the V4 audit at `05eeaca` ([../reaudit-2026-11-28-05eeaca/](../reaudit-2026-11-28-05eeaca/MASTER_ROADMAP.md)).
The V5 prompt named `aa06b2c` (1.3.0) as its snapshot; `main` has moved on by three commits (1.3.1 launch-prompt fix,
SDK 58 upgrade, 1.3.2 bump), so this audit covers the newer state and keeps the prompt as historical comparison.

## Decision

**Proceed to a small corrective patch, then device validation. Do not widen release.**
The V4 fix packets (WS-G to WS-K) are in the code and pass 722/722 tests in CI, and three APKs since then carry their
commit. What is missing is evidence on a real phone: live guidance, Android Auto and TalkBack have not been run on any
1.3.x build, and the emulator's mock GPS did not reach the fused location feed, so SDK58-4 is only partial.
Live guidance stays "not validated for road use".

Four code defects are worth fixing before the next device session, because they are cheap and would otherwise waste it:
the stale "v0.1" About line (V5-UX-02), the non-transactional offline shell refresh (V5-OFF-01), shared places
attribution (V5-POI-01) and the offline open/delete race (V5-OFF-03). Release provenance needs two small process
fixes (V5-REL-02): wait for green CI before the build, and record the APK sha256.

## Where things stand

| Area | State at cf35377 | Evidence |
|---|---|---|
| Build provenance | Builds 7, 8 and 9 record their commit; sha256 not recorded; build 9 started while CI was still running | E-08, V5-REL-02 |
| Tests | CI 722/722 including 10 browser map tests; PC run 711 pass, 1 fail, 10 skipped (Windows-only causes) | E-04, E-06, V5-QA-02 |
| Places (WS-G) | Limiter, single-flight, dedup, radius: verified by tests. Quota still per process | V4-POI-01..04, V5-POI-02 |
| Nearby + live start (WS-H) | Implemented; nearby on launch passed on the 1.3.2 emulator | V4-POI-08, V4-NAV-01 |
| Map (WS-I) | OpenFreeMap online 2D/3D, pan pause, framing, fallbacks; browser tests pass in CI | V4-MAP-01..05, GEO-003 partial |
| Offline (WS-J) | Pack hash checked, staged swap; shell refresh is still in place | GEO-002, V5-OFF-01 |
| Device evidence | SDK58-1/2/3 pass on emulator; LG, DHU, TalkBack, permissions not run | QA-004 |

## Backlog at a glance

119 rows: 102 carried from V4 plus 17 new V5 rows (4 of them aliases). 28 verified fixed, 22 implemented and awaiting
validation, 15 partial, 29 open, 2 blocked, 6 owner checks, 13 proposals, 4 aliases. Active rows by priority:
P0 2, P1 18, P2 34, P3 33. Full list: [PRIORITISED_BACKLOG.csv](PRIORITISED_BACKLOG.csv); per-row changes:
[ROADMAP_RECONCILIATION.md](ROADMAP_RECONCILIATION.md).

## Top risks

1. **Live guidance used without device proof** (QA-004, V4-REL-01, V5-NAV-01). The road-use notice exists
   (`components/nexora/Panels.tsx:1300`), but the owner decision on keeping live as the default is not recorded.
2. **Offline shell corruption** (V5-OFF-01). A failed write during the background refresh can leave `map.html` and its
   scripts from two versions, or missing, while the pack itself is intact.
3. **Wrong provider credit** (V5-POI-01). Licensing exposure is small, but it is a confirmed code defect.
4. **Provenance gaps** (V5-REL-02). Builds are now traceable to a commit, but not to a green CI run or a file hash.
5. **Quota resets on restart** (V5-POI-02). Acceptable on one free Render instance if the budget is set conservatively;
   needs an owner decision, not a database.

## Phase plan

| Phase | Content | Effort (one developer) |
|---|---|---|
| 0 | This audit; CI browser gate; Windows test fixes; provenance checklist (WS-L) | 0.5–1.5 days |
| 1 | Corrective patch (WS-M, WS-N, WS-O), one APK, then device rows on a physical phone + DHU + TalkBack | 2–4 days + 1–2 device days |
| 2 | Provider quota decision, offline hash off the request path, map lifecycle guards, a11y code fixes | 3–6 days |
| 3 | Search this area, place details, recents, map preferences (behind release gates) | 4–8 days |
| 4 | Offline management/hosting, performance budgets, splitting the large files behind tests | 5–12 days |
| 5 | Discovery only: screen-off guidance, self-hosted routing, transit/EV, iOS/CarPlay | sized separately |

## Fix packets for the next APK

File ownership is disjoint; details in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

| Packet | Items | Owns |
|---|---|---|
| WS-L release/QA | V5-REL-02, V5-QA-01, V5-QA-02, V5-OPS-01, DOC-003 | `.github/workflows/ci.yml`, `docs/RELEASE.md`, `docs/DEVICE_TEST_PLAN.md`, `tests/map3d-runtime.test.ts`, `tests/nexora-nearby-anchor.test.ts`, `tests/server-routes.test.ts`, `app.config.ts` |
| WS-M places | V5-POI-01, V5-POI-02 (decision + docs) | `hooks/use-nexora.ts`, `components/nexora/Panels.tsx`, `server/nexora/geocoder.ts`, `render.yaml`, new `tests/nexora-places-attribution.test.ts` |
| WS-N offline | V5-OFF-01, V5-OFF-03, V5-OFF-02 (optional) | `lib/offline-pack.ts`, `lib/offline-pack.web.ts`, `hooks/use-offline-regions.ts`, `server/nexora/offline.ts`, `tests/nexora-offline.test.ts` |
| WS-O map + identity copy | V5-UX-02, V5-MAP-01, GEO-003 residual | `components/nexora/NexoraApp.tsx`, `components/nexora/JourneyMap.tsx`, `server/nexora/map-document.ts`, `server/nexora/map3d-document.ts`, map tests |
| WS-P discovery | V5-FEAT-06 and feature specs | docs only, after the release |

Merge order: **L → N → M → O**, then one release PR that bumps `version` to 1.4.0, then one `production-apk` build
from a clean `main` after CI on that commit is green.

## Owner decisions

1. V4-REL-01: keep live guidance as the default Start with the notice, or gate it behind an opt-in until LG-1..9 pass.
   Recommendation: keep the notice and add a one-line "test build" label until the gates pass.
2. V5-POI-02: accept a conservative in-memory LocationIQ budget on one Render instance (recommended), or pay for a
   durable counter.
3. QA-001: set Render auto-deploy to "after CI checks pass" if the plan allows, and decide whether admins are bound.
4. SEC-013 / V4-REL-03: confirm old credentials are retired and any key from the shared archive is rotated.
5. DEBT-005: app identity stays as it is until a store release is planned.

## Release goals

- 1.4.0: the corrective patch above, built after green CI, sha256 and commit recorded, SDK58 rows plus LG-1..9 on a
  physical Android phone (passenger), R-11 on the DHU, R-5 TalkBack, R-8 permissions.
- Not road-ready until those pass. iOS remains blocked (no build).
