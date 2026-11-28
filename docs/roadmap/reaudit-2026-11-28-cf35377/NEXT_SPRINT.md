# V5 next sprint (ten working days, one developer)

Capacity: 10 days. Reserve 2 days for defects found in device sessions. Owner and device-tester time is separate.

## Entry gate

- This audit merged; packet threads started with the file ownership in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md).

## Plan

| Day | Work | Items |
|---|---|---|
| 1 | WS-L: Windows test fixes, CI browser gate, provenance guard, action bumps, device plan rows for builds 7–9 | V5-QA-02, V5-QA-01, V5-REL-02, V5-OPS-01, DOC-003 |
| 1–2 | WS-N: staged shell refresh with recovery; generation guards | V5-OFF-01, V5-OFF-03 |
| 2 | WS-M: per-collection attribution; quota documentation | V5-POI-01, V5-POI-02 |
| 2–3 | WS-O: About/version copy, lint warning, Leaflet fallback note | V5-UX-02, V5-OPS-01, GEO-003 |
| 3 | Release PR 1.4.0; green CI; one APK with Andrew's approval; record sha256 | G1, G2 |
| 4–5 | Device session on a physical Android phone (passenger) + DHU + TalkBack + aapt | QA-004, V5-NAV-01, BUG-010, A11Y-001, PRIV-001 |
| 6–7 | Reserved: fix what the device session finds | – |
| 8 | Offline hash off the request path; map lifecycle test | V5-OFF-02, V5-MAP-01 |
| 9 | Accessibility code fixes: text sizes, touch targets, selected states | A11Y-004, A11Y-005, A11Y-002 |
| 10 | WS-P specs for search-this-area and place details; V6 baseline | V4-FEAT-01, V4-FEAT-02 |

## Exit gate

- G1–G8 in [RELEASE_READINESS.md](RELEASE_READINESS.md) recorded with results (pass or a named defect).
- Full vitest passes on CI and on the PC.

## Owner work

- Type approval for the 1.4.0 EAS build in the project thread.
- Decide V4-REL-01 (default live with notice vs opt-in) and V5-POI-02 (conservative budget; supply the LocationIQ
  allowance).
- Render: confirm the deployed commit and set deploy-after-CI if available (QA-001).
- Confirm SEC-013 / V4-REL-03 rotations.

## Deferred

Search this area, place details, recents, camera preferences, GPX export, offline update UI, self-hosted routing,
screen-off guidance, iOS. They stay behind the release gates unless Andrew reprioritises.
