# NEXORA Maps — device test plan and release gates

Updated 28 November 2026 for **1.2.x and the next combined APK (1.3.0)**, from the V4 audit at `05eeaca`
(`docs/roadmap/reaudit-2026-11-28-05eeaca/`, RELEASE_READINESS.md §3). **This is a plan, not test results.** Every
case is NOT RUN unless a dated result with a recorded build commit sits next to it.

## What changed since the 1.1.0 plan

- **Start launches live GPS guidance by default** (PR #16, `ce8df0e`). There is no simulation in production
  builds: simulation and test controls appear only in development builds or builds made with
  `EXPO_PUBLIC_NEXORA_DEV_TOOLS=1`. Denying location no longer falls back to a simulation (LG-2).
- The "LIVE GPS · UNVERIFIED FOR ROAD USE" banners were removed in the same PR, **before** LG-1 to LG-10 passed.
  Whether a one-line "not yet validated for road use" notice returns is Andrew's decision (V4-REL-01); until LG-1
  to LG-10 pass on a phone, live guidance is still unverified for road use whatever the screen says.
- Nearby places (Overpass, with a LocationIQ fallback), the 3D map (MapLibre, OpenFreeMap) and the 2D/3D toggle are
  new in 1.2.0 and have no device results (rows N-, S-, M-).
- Every build now records its commit (V4-REL-04, [RELEASE.md](RELEASE.md)). A result only counts if the build's
  commit is known.

## Safe execution and evidence

Run live guidance only as a passenger with someone else driving, while stopped, in a closed area, or on the emulator
with mock GPX routes. No handheld driver tests on public roads; zero speed at a traffic light is not safely parked.
Use synthetic or non-sensitive coordinates with hosted providers, keep to the shared below-one-request-per-second
OSRM budget and normal-view tile use, and never load-test public endpoints, Overpass or LocationIQ.

For every run record: the **build** (EAS build id, version, version code, commit from `extra.commit` and the APK
sha256), date, tester, device model and OS version, emulator or physical, connection, permission setting, and the
fixture (GPX file, test server). Record expected and actual, pass / fail / blocked / not run, logs with coordinates
and tokens redacted, and a screenshot or video with consent. Save screenshots under `docs/screenshots/<build>/`.
Screenshots do not prove live guidance or backend authorisation. Capture no private journeys, plates or faces.

## Builds under test

| Build | Commit | Version (code) | Where | Result so far |
|---|---|---|---|---|
| Combined `production-apk`, 28 Nov 2026 | `e2bd944` (PRs #2 to #8) | 1.0.0 | Andrew's x86_64 Android emulator | Smoke test passed: app opens, map loads, search and route planning work |
| EAS `1a370f81-99c5-4847-ab17-7a4d543f53e8`, 28 Nov 2026 13:16 UTC | **not recorded** (built with `EAS_NO_VCS=1`; probably `05eeaca` or `79d5a6d`, unproven) | 1.2.0 (5) | Not recorded | No device rows run. Results on this build cannot be tied to a commit, so use it only for exploratory checks |
| EAS `72e9ab07-3786-40ac-9aa0-c33d12356eaa` (`production-apk`), 28 Nov 2026 | `e1c7a98` (PR #28; WS-K, WS-G, WS-J, WS-H, WS-I) | 1.3.0 (7) | Andrew's x86_64 Android emulator | Built: this was the "next combined APK". Location Accuracy prompt on cold start seen (fixed in 1.3.1). sha256 not recorded; CI verify on the commit: success (run id not recorded). No device rows recorded |
| EAS `402580a6-ce4b-4d27-8501-417ba34cbc4c` (`production-apk`), 28 Nov 2026 | `58a146b` (PR #29) | 1.3.1 (8) | Not recorded | sha256 not recorded; CI verify on the commit: success (run id not recorded). No device rows recorded |
| EAS `65fb32ed-3dca-4d50-80b8-aea79adf0090` (`production-apk`), 28 Nov 2026 18:15 UTC | `cf35377` (PR #31, Expo SDK 58) | 1.3.2 (9) | Andrew's x86_64 Android emulator | Tester report, 28 Nov 2026: SDK58-1, SDK58-2, SDK58-3 and N-1 (nearby on launch) **pass**; SDK58-4 **partial** (mock GPS from the route player did not reach the fused location provider, so live guidance and the lock-screen card were not exercised); SDK58-5 (Android Auto) **not run**. sha256 **not recorded**. CI verify run 46174774433 passed, but the build was started 27 s after that run began, before it was green (V5-REL-02). Rollback target for 1.4.0 |
| Next: `production-apk` 1.4.0 | `main` after the release PR (WS-L, WS-N, WS-M, WS-O: PRs #33 to #36) | 1.4.0 | Not built yet | Run every row below on it; record sha256 and the green CI run id |
| Next: `production-apk` 1.5.0 | `main` after the release PR (V6 packets B to E: PRs #39 to #42) | 1.5.0 | Not built yet | Run every row below on it; record sha256 and the green CI run id |

Add a row per build as described in [RELEASE.md](RELEASE.md) §3: EAS build id, commit, version (code), the APK
sha256 and the id of the green CI / verify run on that exact commit, which must have finished before the build started.
Results on builds 7 to 9 are second-hand tester reports with no screenshots in the repo.
Older raw test output is kept, dated, in [evidence/](evidence/README.md) and is not a current result.

## How to set up the emulator runs

Install the APK (`adb install -r <file>.apk`). Open Extended controls → Location → Routes and import
`docs/mock-gps/kings-cross-tate-modern.gpx`, or `kings-cross-tate-modern-detour.gpx`, which leaves the route after
about 1.5 km. Set the emulator's single location to the GPX start before launching. Plan King's Cross → Tate Modern
by car, tap **Start**, then play the route. For the Android Auto rows use the Desktop Head Unit
([CAR_DISPLAYS.md](CAR_DISPLAYS.md)).

## Live GPS guidance (production default)

Status: **implemented, unverified for road use.** Verified so far only by unit tests and a mock-GPS drive in the web
build (`docs/live-guidance-mock-drive-2026-11-27.json`). Foreground only: no background location or foreground
service; the screen is kept awake. `hooks/use-live-guidance.ts` watches foreground location (BestForNavigation,
1 s / 2 m), snaps each fix to the route (`shared/nexora/guidance.ts`) and speaks prompts with expo-speech (en-GB).
Off-route needs accuracy ≤ 25 m, movement and 3 stable samples; fixes worse than 25 m, or none for 10 s, mark
guidance degraded.

| # | Case | Expected on 1.2.x / 1.3.0 | Items | Result |
|---|---|---|---|---|
| LG-1 | Start live guidance, allow location | First live start of a version shows the acknowledgement (and the road-use notice if V4-REL-01 adds one); then "Head <compass> on Euston Road", for example "Head west on Euston Road", is spoken and shown. No "Head left/right onto" | V4-REL-01, BUG-012, UX-003 | Mock web: pass. Device: not run |
| LG-2 | Deny location at Start (and "Don't allow" permanently) | A toast explains that location is needed; the app stays in route preview; **no simulation is offered**; Settings can reopen the permission | DOC-003 | Not run |
| LG-3 | Follow the route (mock GPX) | Distance and ETA fall; prompts such as "In 300 yards, turn left onto Southwark Street" at the right distances | BUG-010 | Mock web: pass. Device: not run |
| LG-4 | Detour GPX | One "Off route. Finding a new route." after 3 fixes; a new route from the current position; guidance keeps going | BUG-007 | Mock web: pass. Device: not run |
| LG-5 | Tunnel / GPS off for 10 s | "Weak GPS signal"; no off-route; recovers when fixes return | – | Unit: pass. Device: not run |
| LG-6 | Voice toggle | "Voice on/off" silences and restores prompts; the Settings row reflects it | – | Not run |
| LG-7 | Arrival | "Arrive at your destination", guidance ends, the location watch stops; the trip is saved without "simulated" wording | UX-002 | Mock web: pass. Device: not run |
| LG-8 | Phone call / other audio during guidance | No crash; ducking behaviour recorded | – | Not run |
| LG-9 | App backgrounded mid-route | Guidance stops updating (foreground only); resumes and catches up on return | BUG-013 | Not run |
| LG-10 | iOS silent switch | Record whether prompts play | – | Blocked: no iOS build |

Live guidance stays "unverified for road use" in every document and status until LG-1 to LG-10 pass on a physical
Android phone (and iOS once there is an iOS build).

## Nearby places, live start and 3D map (new in 1.2.0)

| # | Case | Expected | Items | Result |
|---|---|---|---|---|
| N-1 | Location granted, cold start away from London (emulator location set to, say, Manchester) | Highlights and category chips are around the device's position; no request or result near King's Cross | V4-POI-08, BUG-009 | 1.3.2 (9), emulator: nearby on launch pass (tester report, 28 Nov) |
| N-2 | Browse Food while Overpass is unavailable (a test server with `NEXORA_OVERPASS_URL=off`) | LocationIQ results with their credit shown, or a clear error; never an empty list presented as "nothing nearby" | V4-POI-05 | Not run |
| N-3 | Browse a category, pick a place before results arrive, then Directions | The route spinner stays until routes arrive; late nearby results do not replace the chosen place | V4-POI-07 | Not run |
| N-4 | Nearby with location denied | Results are labelled with the area they are for (map centre), never presented as "near you" | V4-POI-08 | Not run |
| S-1 | Live Start with the route origin about 5 km from the device | Offered "Route from your location" before guidance starts; no repeated "Off route" | V4-NAV-01 | Not run |
| M-1 | Plan a route in 2D, switch to 3D | The whole route is in view | V4-MAP-01 | Not run |
| M-2 | Pan the 3D map during guidance | The view stays where it was put until Recenter | V4-MAP-02 | Not run |
| M-3 | 3D on a loop route (out and back) | The camera follows the road and does not flip | V4-MAP-03 | Not run |
| M-4 | 3D with map tiles blocked, or switch theme while offline | Falls back to 2D with a notice; the route stays visible | V4-MAP-04 | Not run |
| M-5 | 2D ↔ 3D toggle repeatedly, then end guidance | No blank map, no stuck loading state | V4-MAP-05 | Not run |
| M-6 | Offline pack installed, Settings → "Use offline map" on. Make the pack fail to open (e.g. aeroplane mode plus a corrupted or half-deleted pack), wait for "Offline map pack could not be opened", restore the pack, tap Retry map | The map page reloads (loading, then the offline map), with no earlier zoom replayed; a fresh zoom tap still zooms once | POSTV6-MAP-01 | Not run |

## Expo SDK 58 upgrade (React Native 0.88, first APK after the upgrade)

The SDK 57 → 58 upgrade changes native code (React Native 0.86 → 0.88, gesture handler 3, react-native-webview 14, expo-file-system file handles). Cloud checks (typecheck, lint, unit tests, Android JS export, Android prebuild) pass; these need the emulator or a phone.

| # | Case | Expected | Result |
|---|---|---|---|
| SDK58-1 | Cold start on the x86_64 emulator | Reaches the full map UI, no red screen or native crash | 1.3.2 (9), emulator: pass (tester report, 28 Nov) |
| SDK58-2 | 2D map: pan, tap to drop a pin, plan a route | Map loads in the WebView, pin and route appear, retry works after a server wake-up | 1.3.2 (9), emulator: pass (tester report, 28 Nov) |
| SDK58-3 | Download the offline London pack, then go offline and open the map | Download completes and verifies; offline map renders tiles | 1.3.2 (9), emulator: pass (tester report, 28 Nov); interrupted download not tested |
| SDK58-4 | Live guidance with mock GPS, lock the screen | Voice prompts, lock-screen card updates and clears on arrival; no heads-up banner while the app is open | 1.3.2 (9), emulator: **partial**. The Extended controls route player did not reach the fused location provider, so guidance never received fixes. Retry: open the app first, then play the route, or send `adb emu geo fix <lon> <lat>` in a loop, or use a phone as a passenger |
| SDK58-5 | Android Auto desktop head unit (if available) | Car screen opens with manoeuvre icons | 1.3.2 (9): not run |

## Carried-over checks from the 27 Nov sprint

Run on the next combined APK. Screenshots taken before 1.1.0 show the old "Head left onto …" depart wording and the
simulation banner, so retake them.

| # | Item | Case | Expected | Last result |
|---|---|---|---|---|
| R-1 | BUG-001 | Let Render sleep 20+ min, then cold-launch | Waking notice at once; map, then search, within about a minute; no failed first request | Not run |
| R-2 | BUG-008 | Android back key in idle, sheet open, preview and guidance | Idle exits, a sheet closes, guidance asks "End guidance?" | e2bd944: guidance case seen |
| R-3 | BUG-009 | Clear app data, open the app twice | Onboarding shows once; "Use my location" works | Not run |
| R-4 | UX-003 | Start live guidance twice, then install a build with a higher `version` | No acknowledgement on the second start; asked again after the bump (1.2.0 to 1.3.0) | Not run |
| R-5 (A-1) | A11Y-001, A11Y-006, FEAT-001 | TalkBack on, voice muted, live trip on the mock GPX | Each new step announced once; the step list reads every step without the map | Not run |
| R-6 | BUG-005 | Plan a route with left, right and U-turns | Arrow matches each turn | e2bd944: left and straight-on seen |
| R-7 | BUG-007 | Detour GPX with the network throttled | New route within about 10 s or a clear message; guidance keeps going | Not run |
| R-8 (P-1) | PRIV-001 | `aapt dump permissions <apk>` | No `RECORD_AUDIO` | Not run |
| R-9 | SEC-002 | `adb shell am start -a android.intent.action.VIEW -d "manus265420090014141://oauth/callback?code=x"` | NEXORA's not-found screen; no login, no call to a Manus host | e2bd944: route present (fixed in 1.1.0) |
| R-10 | UX-005, UX-009, UX-010 | Guidance X button; server waking while a sheet is open; first live start | X asks before ending; notice visible above sheets; no system permission dialog during guidance | Not run |
| R-11 (C-1) | BUG-010, BUG-011, BUG-012 | Live mock GPX King's Cross → Tate Modern with the Android Auto DHU and the lock-screen card | Phone, step list, car screen and lock-screen card all show the next turn and the distance to it, not the step being driven | Not run |

## Development-build checks (simulation)

Only on a development build or one made with `EXPO_PUBLIC_NEXORA_DEV_TOOLS=1`; a production APK must not show any
of these controls (check that too). Open as guest and deny location. Pick a clearly labelled London demo
destination, set a manual origin and request a route. If no provider is reachable, the error shows; a synthetic
fixture is only used when explicitly chosen, and synthetic routes are drawn dashed. Start **simulation**: a
persistent simulation badge, no bottom tabs. Advance instructions and progress, inject labelled tunnel/drift,
offline, off-route and closure fixture events, and check recovery and reroute explanations. Small ETA changes do
not reroute; one unverified demo report cannot close a road. Manual reports are blocked while moving. Complete
arrival and check that watchers and session state stop. No demo report may reach a live service.

## Minimum physical device matrix

Models/OS versions below are selection criteria, not devices tested or claims of current platform support. Choose actual devices within the installed SDK's supported range; record exact versions. Real-device access is a blocker until supplied.

| Slot | Device selection | Required coverage | Current evidence |
| --- | --- | --- | --- |
| iOS-small | Small-screen physical iPhone, minimum supported iOS | Safe areas, large fonts, VoiceOver, permission deny/allow, WebView attribution, landscape | NOT RUN |
| iOS-main | Current supported mainstream physical iPhone/iOS | Foreground GPS, app switch/lock/restart, Low Power Mode, Bluetooth interruptions | NOT RUN |
| Android-mid | Midrange physical Android, minimum supported OS | TalkBack, process death, permission precision/denial, WebView, battery/data/frame rate | NOT RUN |
| Android-current | Current supported Android physical handset | Permission revocation, background restrictions, audio focus, rotation, storage pressure | NOT RUN |
| Android-low | Supported lower-resource/small-screen Android | Memory pressure, slow network, long session, dynamic font and touch targets | NOT RUN |
| Web | Desktop Chrome/Safari/Firefox and mobile browser within supported range | Keyboard/focus, resize, iframe referrer/cache, permission/empty states | NOT RUN; planning only |
| Native-offline | Physical iOS and Android development builds with verified local engine | Airplane-mode fresh search/start/reroute, graph boundary/integrity | BLOCKED: no approved offline stack |
| Car-display | Android Auto Desktop Head Unit, then a real car; CarPlay after Apple entitlement | Platform-specific UI, entitlements, interaction/audio restrictions | NOT RUN: Android Auto built (docs/CAR_DISPLAYS.md), untested; CarPlay blocked on Apple entitlement |

Emulators/simulators support deterministic and layout checks but cannot substitute for GPS, Bluetooth, thermals, battery, native lifecycle or car-display validation. Use an approved development build for custom native modules; Expo Go/WebView preview is not proof that they work.

## Original acceptance cases and execution details

The manifest retains acceptance clauses ACC-01 through ACC-12 verbatim. These procedures complement, never replace, their full requirements.

### ACC-01 — guest and foreground permission

Fresh guest install opens map without registration; deny, deny permanently, allow later, approximate/precise where supported, revoke in OS settings and return. Manual origin still works. Verify contextual prompt, no permission wall, real GPS accuracy/age distinct from simulator and watcher teardown after end. Check permissions on every physical iOS/Android slot. Status: NOT RUN.

### ACC-02 — real search versus demo

Use a configured licensed/self-hosted geocoder for known London address/postcode and check returned source/attribution. Test malformed/empty/long/no-result query, debounce/cancel and provider timeout/quota. With URL/key absent, show setup/labelled demo, never claim a live result. Confirm no request is made to public Nominatim and no invented hours/business data appears. Status: NOT RUN; live geocoder requires configuration.

### ACC-03 — route/profile integrity

One non-sensitive permitted case for each independently configured car/foot/bike graph; verify response code, bounds, distances/durations/steps/geometry, provider source and no-route. Distinguish unreachable endpoint and unsupported profile. Check origin/mode/preferences/stops only if supported and compare/start simulator. Alternatives requested but absent must not create duplicate/fabricated routes. Legal/speed-limit/traffic/cost/lane unknowns remain unknown. Status: NOT RUN; no modes considered verified here.

### ACC-04 — scoring and arithmetic

Unit/integration fixtures for missing dimensions, renormalised 0.50/0.20/0.15/0.15 versioned weights, infeasible/legal exclusions, conflicting preferences, simplicity based on actual steps, distinct alternatives, metric/imperial conversion and fuel/energy/cost units. Unknown cost is not zero; explanations agree with inputs. Status: NOT RUN.

### ACC-05 — stable rerouting

Replay repeated changes below max(180 seconds, 10% remaining time), above threshold stable across samples, cooldown/hysteresis, lock/user override and no-route. Verified closure/legal infeasibility/genuine off-route override soft lock and cooldown; unverified incident cannot. Drift/jump/tunnel/parallel-road/roundabout cases show uncertainty and need consistent samples. Safety stop guidance instead of abrupt illegal detour. Status: NOT RUN.

### ACC-06 — simulator and location confidence

Check every state transition idle/planning/preview/navigating/degraded/offline/rerouting/arrived/ended, next turn/progress/arrival, start/end/recenter/mute actions and crash/restart minimal-session recovery. Inject drift/off-route/tunnel/GPS loss and network restore. Since 1.2.0 production builds start **live GPS** guidance; the deterministic simulator exists only in development builds (`DEV_TOOLS`), where its label must survive every state. Run the live half with mock GPX routes (LG-1 to LG-10 below) and the simulator half on a development build. Status: NOT RUN.

### ACC-07 — isolated community/moderation

Safely stationary manual report/confirm/not-there; compatible segment/direction/time dedupe, rate limits, TTL expiry/retraction, stale labels, review/reject/appeal fixtures. Check blocked UK camera/police categories via UI and tampered payload. Confirm no hard closure from one unverified report and no live network publication. Local moderation explicitly demo-only; anonymous production admin routes must be unavailable/deny access, not an exposed demo console. Status: NOT RUN.

### ACC-08 — failure and offline disclosure

Deny permissions, lose network/GPS, inject slow response/timeout/quota/invalid schema/no data and recover. No UI freeze or invented route/location/business/safety fact. Cached route/tiles show cache timestamp, not live traffic or offline graph coverage. Disabled features have prerequisite messages and no false working controls. Status: NOT RUN.

### ACC-09 — genuine offline navigation gate

BLOCKED until permitted offline map packages plus local geocoder/routable graph/profiles/instructions/native rerouter exist. Then test download size/free space/progress/cancel/resume, checksum/version/expiry, atomic update/rollback, deletion/storage pressure and boundary warning. In airplane mode start a new route, search a new destination and create a new reroute wholly in graph. Old traffic unavailable/aged; reconnect queues revalidate expiry. Public standard OSM tiles must never be bulk downloaded. Cached geometry or an online server does not pass this case.

### ACC-10 — privacy and authorisation

Guest save/history opt-in persists only as intended; local export contains owned data and no secrets; deletion clears owned keys/watchers/session state and stays cleared after restart. Inspect network and redacted logs for raw GPS/traces/tokens. For future accounts/shares, test ownership isolation, high-entropy expiry/revoke/arrival stop, inaccessible expired URL and no referrer leakage; those cases remain blocked unless implemented. Run actual secret/dependency scans and anonymous/admin privilege tests. Status: NOT RUN.

### ACC-11 — accessibility and driving focus

VoiceOver/TalkBack meaningful order/labels, keyboard web navigation/focus, large fonts without clipping, contrast and colour-independent symbols, reduced motion, minimum 44pt iOS/48dp Android targets, small phone/landscape/safe area and map attribution not covered. Focus mode removes tabs/dense forms; moving playback blocks keyboard/manual reporting and cannot be casually bypassed via a passenger switch. Audio-only/hands-free controls are blocked until implemented and validated. Status: NOT RUN.

### ACC-12 — native lifecycle/audio/device gate

Physical-device tests for permission variants, app background/lock/foreground, process kill/restart, interrupted sessions/calls, audio focus/Bluetooth route changes, rotation, screen reader and weak-GPS recovery. Measure session duration, frame rate, data, thermals and battery on defined fixtures with consent. Background/voice functionality stays unavailable unless truly built and tested. Separate CarPlay/Android Auto approval and tests required; store release outside MVP. Status: NOT RUN.

## Automated verification and benchmark evidence

Run `pnpm check`, `pnpm lint` and `pnpm test` on the actual commit and retain their complete output/exit codes. Inventory which tests are unit/integration; the presence of a `test` script is not E2E coverage. Record E2E tooling/commands only when it exists. Add pure-domain fixtures for route scoring/stability, expiry/dedupe, invalid provider response, units and permission teardown. Mock timeout/quota/closures locally rather than stressing public providers. No commands were executed for this documentation snapshot.

Master-brief goals are not achieved measurements: route median <=2 s/p95 <=5 s on a defined permitted good-network London dataset, beta crash-free sessions >=99.5%, smooth midrange map interaction, better false-reroute behaviour without illegal/infeasible routes, ETA calibration, missed turns/recovery, battery/data, completion/accessibility/workload. Define sample size, devices, network, provider permissions, corpus, baseline and confidence/percentile method before collecting. Never claim superiority to Google/Waze from synthetic replay or an anecdote. Public OSRM load benchmarks are not authorised.

## Release gates and proposed owners

| Gate | Evidence required | Proposed responsible role | Current disposition |
| --- | --- | --- | --- |
| G0 traceability | Every original clause in manifest/roadmap; honest flags/prerequisites | Main agent/product owner | Documentation generated; feature evidence pending |
| G1 P0 functional | Actual type/lint/unit/integration/E2E outputs and ACC-01..08/10..11 results | Engineering + QA | NOT RUN; no completed P0 claim |
| G2 provider/licence | Profiles, geocoder, attribution/referrer/cache, restrictions, quotes/terms/processor register | Provider/licence owner | BLOCKED; hosted tests are not production |
| G3 privacy/security | DPIA where needed, legal notice/contact, retention, export/delete, scans, ownership/admin tests | Privacy + security lead | BLOCKED; drafts only |
| G4 device/accessibility | Named physical iOS/Android matrix, assistive tech, lifecycle/audio/battery evidence | Mobile QA + accessibility lead | BLOCKED; no physical results |
| G5 native road guidance | Validated native SDK/graph, matching/voice/foreground-background safety, controlled field tests | Navigation safety lead | BLOCKED; foreground live GPS guidance ships by default since 1.2.0 but LG-1 to LG-10 have no device results |
| G6 offline graph | Offline-permitted source, local graph/index and full ACC-09 evidence | Offline engineering + QA | BLOCKED; no public tile downloads |
| G7 live community | Licensed authority feeds, real RBAC admin, redacted audit, staffing/SLA/appeals | Moderation operations | BLOCKED; local demo only |
| G8 car displays | Separate CarPlay/Android Auto entitlements, approved integrations/platform tests | Native/platform owner | BLOCKED: Android Auto code ready for DHU test; CarPlay needs Apple entitlement |
| G9 public pilot/release | Approved pilot consent, all applicable gates, risk sign-off/rollback, store policy review and explicit release approval | Product/controller/release owner | NOT AUTHORISED |

Roles must be assigned to actual people before beta. A gate stays blocked/not-run until proof exists; documentation or a working web preview cannot clear it. The main agent must update only the exact proved feature/subfeature, not an entire mixed paragraph after testing one control. Keep unverified advanced clauses discoverable and disabled.
