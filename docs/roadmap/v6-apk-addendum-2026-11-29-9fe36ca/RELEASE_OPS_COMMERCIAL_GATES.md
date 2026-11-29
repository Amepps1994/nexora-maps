# Release, operations and commercial gates (Packets 3 and 4)

## Packet 3 — exact artifact and release proof

Carries QA-004, V5-REL-02, V6-REL-01, V6-IOS-01.

**Current rule (docs/RELEASE.md, read 29 Nov 2026):** every EAS build needs Andrew's typed approval in the project
thread; build only from a clean `main` with `requireCommit`, after the CI `verify` run on that exact SHA has finished
green; record the build row afterwards. No build is authorised by this addendum.

Per-build record (gate R-1), extending RELEASE.md §3:

| Field | Build 11 (1.5.0) | Build 12 (1.5.1) |
|---|---|---|
| EAS id / profile | 51c27b2b-9379-4b8b-acd9-816f1a36e45d / production-apk | not recorded in repo |
| Commit | af4f01f | 9fe36ca (embedded, owner static) |
| CI run on that SHA | 46265748490 (project memory) | 46270151538 |
| APK sha256 | c2ba1a10…7847748 (project memory; PR #44 open) | db2b4a80…a861831 (owner) |
| Signer cert sha256 | not recorded | db641227…2fce18 (owner) |
| Dirty state | clean (requireCommit) | Gradle VCS `NO_SUPPORTED_VCS_FOUND`; EAS git mode implied by requireCommit, unverified |

Gate R-2: compare build 11 and 12 signer certificates before any keystore change; never change keys without a recorded
decision. Gate R-3: inspect the store AAB and generated splits when one exists; the universal APK's 16 KiB alignment is
positive evidence, not certification. Gate R-4: device matrix ([DEVICE_MATRIX.md](DEVICE_MATRIX.md)).

Android store planning (not started): app identity and upgrade path from the Manus package, AAB with Play App Signing,
target API at submission, permissions declarations (foreground-service location type), Data safety form from the
PRIVACY table, listing/support/contact, content rating, closed testing per account requirements, staged rollout,
redacted crash/ANR reporting, forward-hotfix plan. iOS: archive, signing, privacy manifest + required-reason APIs,
physical devices, VoiceOver/Dynamic Type/audio/offline/permissions, TestFlight and review. Re-read official policies
at the time; no deadlines or Console state are asserted here.

## Packet 4 — operations, costs and commercial gates

| ID | Gate | Status (29 Nov) |
|---|---|---|
| V5-POI-02 | Durable multi-instance quota | Open; in-memory, resets on Render restart |
| V6-PROV-01 | Provider register: intended use, offline/redistribution, privacy, attribution, freshness, quota, price | Open; all current providers are community/free tier without SLA |
| V6-OPS-01 | Bounded caching/concurrency; immutable pack publication; transactional integrity/recovery | Partial (server bounds, sha256-verified packs) |
| V6-PERF-01 | Device profile before any renderer rewrite | Open; needs device |
| V6-ARCH-01 | Identity/versioning plan | Partial (API contract v1) |
| V6-MON-01..03 | Entitlements, verified billing, cost stress | Proposed only |

Commercial rules: entitlements follow delivered value and measured per-user cost; illustrative prices are hypotheses;
lifetime plans never promise unlimited recurring-cost services; billing needs server-verified transactions, idempotent
entitlements, restore, refund/revoke, pending/grace/expiry, cancellation, offline and reinstall cases; a client boolean
is never purchase proof; stress costs across free users, supplier bursts, taxes/fees/refunds/support and lifetime
reserves. Free hosting and community APIs are not a commercial SLA. Load tests use local mocks or approved staging
only. No product creation, purchase, provisioning or charge is authorised. The 16–25 person-day commercial estimate is
historical and provisional.
