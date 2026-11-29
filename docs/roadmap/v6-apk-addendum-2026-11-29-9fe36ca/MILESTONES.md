# Dependency milestones (from `9fe36ca`, 29 Nov 2026)

Estimates are remaining person-days, provisional. Completed V6 and post-V6 work is sunk and is not charged again.

| Milestone | Contents | Depends on | Exit criteria | Remaining estimate |
|---|---|---|---|---|
| **M0 Housekeeping** | Commit the two PC-only folders (`v6-audit-2026-11-28-65ab9cf`, `post-v6-update-2026-11-29-af4f01f`) via a docs PR; merge or close PR #44; add a DEVICE_TEST_PLAN row for build 12 (1.5.1) | — | Both folders on `main`; build 11 and 12 rows with sha256 + CI run id; PC tree clean for `requireCommit` | 0.25 |
| **M1 QA and supply evidence** (Packet 1) | V6-QA-01, V6-SUPPLY-01 | M0 | Seam tests added; current CI + one PC run recorded with exact env; advisory report | 2–5 |
| **M2 Privacy, permissions, accessibility** (Packet 2) | V6-PRIV-01, V6-PRIV-02, V6-A11Y-01, V6-A11Y-02 | M1 for test harness; owner decisions for controller/contact/retention and lock-screen visibility | Data-flow table drives disclosures; backup rules decided; permission inventory justified; a11y automated checks pass | privacy 2–5, a11y 1.5–3 |
| **M3 Artifact proof + device acceptance** (Packet 3) | V6-REL-01, QA-004 / V5-REL-01, DHU | M2 code changes merged and a new build (separately approved) | DEVICE_MATRIX.md rows dated on one recorded build; signer continuity checked | 2–4 (device) |
| **M4 Operations and provider gates** (Packet 4) | V5-POI-02, V6-PROV-01, V6-OPS-01, V6-PERF-01, V6-ARCH-01 | M1; V6-PERF-01 needs M3 device | Durable quota or recorded decision; provider register; profile captures | 4–8 |
| **M5 iOS** | V6-IOS-01, LG-10 | M2, Apple account | TestFlight build with device results | 5–10, excludes review waits |
| **M6 Commercial** (proposed) | V6-MON-01..03 | M4 cost data | Owner-approved model; no purchase/provisioning without separate authority | 16–25 (historical, provisional) |
| **M7 One feature increment** (Packet 5) | One of search-this-area, place details, recents, camera follow options, GPX export, offline coverage/hosting | M1–M3 | Pilot-backed acceptance for the chosen item | per choice |

Critical path to a store-ready Android build: **M0 → M1 → M2 → M3**, with M4 provider decisions needed before any
public listing. Offline maps and offline search must never be presented as offline routing (no on-device engine).
