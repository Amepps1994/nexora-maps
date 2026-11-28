# V5 performance and resilience plan

No numbers here are estimated as if measured. Only E-13 was measured in this audit.

## Measured

| Measure | Environment | Samples | Result |
|---|---|---|---|
| Synchronous SHA-256 of a synthetic file, 1 MB reads (same loop as `server/nexora/offline.ts:28-40`) | PC, Windows 11, Node 26, warm OS cache | 3 per size | 50 MB: 17–18 ms; 250 MB: 86–87 ms |

The London pack is 56,370,125 bytes. Expect a one-off block of tens of ms locally per process start; Render free CPU is
slower and unmeasured. Hence V5-OFF-02 is P3.

## Benchmarks to add (local, no public providers)

| ID | Fixture | Metric | Budget (set after first baseline) |
|---|---|---|---|
| PB-1 | Synthetic 56 MB / 250 MB packs in a temp dir; cold cache (new process) | `/api/nexora/offline` p50/p95 cold and warm; `/api/health` p95 during the cold call | health p95 unchanged ±20 ms |
| PB-2 | Stub Overpass/LocationIQ on loopback with 0/500/5000 ms delay and 429/503 | nearby p95, queue rejections, budget counters | no request waits behind a stalled provider > deadline |
| PB-3 | Restart simulation for the geocoder budget | counters after restart, UTC rollover | documented behaviour holds |
| PB-4 | Android mid-range phone, release APK | cold start to usable map, JS FPS during guidance, map update message rate | record baseline first (PERF-001) |
| PB-5 | Battery over a 20-minute passenger trip | % drop, screen on | record baseline first |

## Resilience scenarios (stubs only)

- Render cold start: the client shows "waking" and recovers (BUG-001/BUG-013); device row R-1.
- Overpass down → LocationIQ fallback with its own credit (N-2, V5-POI-01).
- LocationIQ budget exhausted → clear error, Overpass still served.
- OSRM demo down → route error with retry; guidance keeps last route.
- OpenFreeMap style or tiles fail → 3D/flat page sends `no3d`, app falls back to Leaflet (V4-MAP-04, covered by browser
  fixtures); Leaflet fallback tiles come from OSM (GEO-003).
- Offline shell write failure → previous shell kept (V5-OFF-01, after WS-N).
- Network switch mid-download → staging discarded, installed pack kept (GEO-002).

## Regression budgets

Set from PB-1..PB-5 baselines in the V6 audit; until then no budget is enforced in CI to avoid flaky gates.
