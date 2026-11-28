# V5 release readiness (cf35377, 1.3.2)

**Verdict: not ready for road use or wider release. Ready for a corrective patch (1.4.0) and a device session.**

## 1. Build evidence

| Build | Version (code) | Commit | SDK | sha256 | CI on commit | Device evidence |
|---|---|---|---|---|---|---|
| EAS `65fb32ed-3dca-4d50-80b8-aea79adf0090` | 1.3.2 (9) | `cf35377` | 58 | NOT RECORDED | 46174774433 success, but the build was created 27 s after CI started (V5-REL-02) | Emulator: SDK58-1/2/3, nearby-on-launch pass; SDK58-4 partial; SDK58-5 not run (tester report, E-09) |
| EAS `402580a6-ce4b-4d27-8501-417ba34cbc4c` | 1.3.1 (8) | `58a146b` | 57 | NOT RECORDED | success | Not recorded |
| EAS `72e9ab07-3786-40ac-9aa0-c33d12356eaa` | 1.3.0 (7) | `e1c7a98` | 57 | NOT RECORDED | success | Location Accuracy prompt on cold start seen (fixed in 1.3.1) |
| EAS `982fc723`, `1a370f81`, `c9027dec` | 1.2.0 (6, 5, 4) | none recorded | 57 | – | – | Exploratory only |

`aa06b2c` (the V5 prompt's snapshot) is not on `main`; the equivalent squash is `e1c7a98`, built as 1.3.0 (7).

## 2. Checks run for this audit

| Check | Environment | Result |
|---|---|---|
| `tsc --noEmit` | PC, Windows 11, Node 26 | exit 0 |
| `vitest run` (full) | PC | exit 1: 722 tests, 711 pass, 1 fail, 10 skipped; `server-routes` afterAll timeout; `nearby-anchor` CRLF (V5-QA-02) |
| `vitest run tests/server-routes.test.ts` | PC | 58/58 pass |
| CI run 46174774433 | GitHub ubuntu-latest, Node from `.nvmrc` | success: typecheck, lint (0 errors, 1 warning), 722/722 tests, map3d-runtime executed (10), server build |
| Lint locally | – | NOT RUN (pnpm not on PATH; CI is the source) |
| Server build locally | – | NOT RUN (CI passed) |
| Android bundle export | – | NOT RUN |
| Render health / deployed commit | – | NOT RUN (needs owner dashboard; external) |
| APK permission dump (R-8) | – | NOT RUN (needs APK download approval) |

## 3. Device rows

Status vocabulary: PASS, PARTIAL, NOT RUN, BLOCKED. Nothing below is marked PASS without a tester report.

| Row | What | 1.3.2 status |
|---|---|---|
| SDK58-1 | Cold start on x86_64 emulator | PASS (emulator, tester report) |
| SDK58-2 | 2D map, pin, route | PASS (emulator, tester report) |
| SDK58-3 | Offline London pack download and render | PASS (emulator, tester report) |
| SDK58-4 | Live guidance with mock GPS, lock screen | PARTIAL: mock GPS did not reach the fused provider |
| SDK58-5 | Android Auto DHU | NOT RUN |
| N-1 | Nearby on cold start away from London | PASS (emulator "nearby-on-launch") |
| N-2..N-4 | Provider fallback credit, pick-before-results, location denied | NOT RUN |
| S-1 | Live start 5 km from route origin | NOT RUN |
| M-1..M-5 | 3D framing, pan, loop, fallback, toggle | NOT RUN on device (browser fixtures pass in CI) |
| LG-1..LG-9 | Live guidance rows | NOT RUN |
| LG-10 | iOS silent switch | BLOCKED: no iOS build |
| R-1..R-11 | Carried-over rows | NOT RUN on 1.3.x (R-2, R-6, R-9 partial on e2bd944 only) |
| TalkBack (R-5) | Announcements, step list | NOT RUN |

The checklist with result fields is [DEVICE_VALIDATION_CHECKLIST.md](DEVICE_VALIDATION_CHECKLIST.md).

## 4. Gates for 1.4.0

| Gate | Requirement | Now |
|---|---|---|
| G1 | CI `verify` green on the exact commit before `eas build` | Not enforced (V5-REL-02) |
| G2 | Build commit and APK sha256 recorded in DEVICE_TEST_PLAN | Commit yes, sha256 no |
| G3 | LG-1..9 on a physical Android phone, passenger or closed area | NOT RUN |
| G4 | R-11 on the Android Auto DHU | NOT RUN |
| G5 | R-5 TalkBack | NOT RUN |
| G6 | R-8 no RECORD_AUDIO | NOT RUN |
| G7 | Owner decision V4-REL-01 recorded | Pending |
| G8 | About shows the real version (V5-UX-02) | Fails on 1.3.2 |

## 5. Security, permissions, providers

- `.env` is ignored (`.gitignore:71`) and not tracked; only `.env.example` is in git. Archive rotation (V4-REL-03) and
  old credential retirement (SEC-013) are owner checks.
- Branch protection: `verify` required, admins not bound (QA-001).
- Providers in use: OSRM public demo (routing), LocationIQ (search, places fallback), Overpass (places), OpenFreeMap
  (online map), OSM tile server (Leaflet fallback only, GEO-003), TfL (disruptions). All free tiers; no paid service.

## 6. Version and API compatibility, rollback

- The 1.3.x client talks to the same `/api/nexora/*` endpoints; WS-M/WS-N/WS-O plans keep response shapes compatible,
  so build 9 keeps working against the patched server.
- APK rollback: reinstall build 9 with `adb install -r -d` (allows the lower version code). Same package id, so app
  data is kept on a normal upgrade; a downgrade keeps data only if the stored formats are unchanged, which the plans
  preserve (the offline `shell/` layout stays readable). This downgrade path has not been tested on a device.
- Backend rollback: Render "Rollback" to the previous deploy, then a revert PR (docs/RELEASE.md §2).
