# V5 capability and journey matrix (cf35377)

Legend: **complete** (code + tests + some device evidence), **implemented** (code + tests, no device evidence),
**partial**, **missing**, **blocked**. "Emulator" means the 1.3.2 x86_64 emulator results relayed by the tester.

| Journey step | Android phone | Web (Expo web) | Android Auto | iOS | Acceptance for "complete" |
|---|---|---|---|---|---|
| Explore map (online) | complete (emulator SDK58-2) | implemented | n/a | blocked | Map, pan, pin on a physical phone |
| 3D map | implemented (browser fixtures in CI) | implemented | n/a | blocked | M-1..M-5 on device |
| Search | complete (online) | implemented | n/a | blocked | – |
| Nearby / highlights | implemented; launch anchor passed on emulator | implemented | n/a | blocked | N-1..N-4; per-collection credit (V5-POI-01) |
| Plan (multi-stop, profiles, TfL) | complete | complete | n/a | blocked | – |
| Start (origin check) | implemented | implemented | n/a | blocked | S-1 |
| Live guidance | implemented, unverified for road use | mock web only | implemented, not run | blocked | LG-1..9 physical phone |
| Arrival | implemented | mock web pass | not run | blocked | LG-7 |
| Offline map | partial (emulator download and render pass; shell refresh not transactional) | n/a | n/a | blocked | SDK58-3 + Offline-int |
| Offline search | implemented | n/a | n/a | blocked | Airplane-mode search on device |
| Offline routing | missing | missing | missing | missing | Not planned |
| Settings | partial (About says v0.1) | partial | n/a | blocked | V5-UX-02 fixed |
| Lock-screen card | implemented | n/a | n/a | blocked | SDK58-4 |
| TalkBack | implemented, not run | n/a | n/a | n/a | R-5 |
