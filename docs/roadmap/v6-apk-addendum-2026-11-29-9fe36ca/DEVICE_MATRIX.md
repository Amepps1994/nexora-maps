# Device protocol and matrix for 1.5.1 (build 12) and later

**A plan, not results.** Installing or running the APK is not authorised by the current brief; every row is
NOT RUN until a dated result on a build with a recorded commit, sha256 and signer sits next to it. Existing row IDs
in [docs/DEVICE_TEST_PLAN.md](../../DEVICE_TEST_PLAN.md) are reused; new rows are marked *new*.

## Safety

Passenger-operated, safely parked, closed area, or emulator with mock GPX only. Zero speed at lights is not parked.
Synthetic or non-sensitive journeys only; no private GPS traces in the repo. No load on public providers. A screenshot,
a mock drive or passing host tests are never road-use proof.

## Record per run

Build (EAS id, version/code, `extra.commit`, APK sha256, signer cert sha256), tester, device model/OS, physical or
emulator, connection, permission state, fixture, expected, actual, pass/fail/blocked/not run, redacted logs.

## Matrix

| Area | Rows | Covers | Device |
|---|---|---|---|
| Location permission | LG-2, *P-2 approximate only*, *P-3 revoke mid-trip*, *P-4 denied then Settings* | denied / approximate / revoked | Android physical + emulator |
| Guidance | LG-1, LG-3, LG-4 (reroute), LG-5 (tunnel / reacquisition), LG-7 (arrival), *G-8 overlap/loop route* (GEO-001), *G-9 multi-stop* | route following, reroute, stops, arrival | Android physical (passenger) + emulator GPX |
| Audio and lifecycle | LG-6, LG-8 (calls/other audio), LG-9 (background), *L-1 lock and resume*, *L-2 rotation*, *L-3 60-min session* | voice, ducking, foreground/lock/resume, long sessions | Android physical |
| Lock-screen card | SDK58-4, *L-4 card cleared after end/crash* (V6-NOTIF-01, BUG-014) | | Android physical |
| Offline | SDK58-3, M-6 (Retry, POSTV6-MAP-01), *O-1 update pack*, *O-2 offline search* (V6-OFF-01), *O-3 delete during download* (V5-OFF-03), *O-4 restart after kill mid-install* (V5-OFF-01), *O-5 low storage* | | emulator + physical |
| Map | M-1..M-5, *M-7 zoom after remount* (V6-MAP-02) | Retry, fallback, zoom | emulator + physical |
| Data | *D-1 upgrade 1.4.0 data → 1.5.1* (V6-DATA-01), *D-2 save 500th / 501st place* (POSTV6-DATA-01), *D-3 delete then restart* (V6-DELETE-01), *D-4 export file* | | emulator |
| Car | SDK58-5, R-11, *C-2 route A/B same ends different interior on DHU* (POSTV6-CAR-01) | Android Auto DHU, then head unit (separate acceptance) | DHU / head unit |
| Accessibility | R-5 (TalkBack), *A-2 font 200%*, *A-3 reduce animations*, *A-4 targets* | | physical |
| Platform | *K-1 16 KiB page-size device or emulator image* , R-8 (aapt permissions), *K-2 deep link `manus…://anything`* | runtime page size; permissions; deep-link input | emulator (16 KiB system image) |
| iOS | LG-10, VoiceOver, Dynamic Type | separate; blocked (no iOS build) | iPhone |

Android LG-1..LG-9 and iOS LG-10 stay distinct. Android Auto DHU acceptance, head-unit acceptance and CarPlay
(entitlement + native) are three separate gates.

## Minimum devices

1 mid-range Android 14+ physical phone; the x86_64 emulator (Andrew's PC); one 16 KiB page-size emulator image;
Android Auto DHU; later 1 iPhone.

Effort: 2–4 days for the Android matrix (planning envelope, not a result).
