# Current validation record — 29 November 2026

## Checks actually performed for this addendum

| Check | Where | Result | Notes |
|---|---|---|---|
| Read git history `65ab9cf..9fe36ca` and the follow-up diffs' file lists | cloud clone of `main` | Done | 13 commits; see EVIDENCE_REGISTER E-01 |
| Read CI run 46270151538 (push, `9fe36ca`, 13:57Z) through the GitHub API | GitHub Actions, ubuntu-latest | **success** | Node v22.23.5, pnpm 9.12.0, `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm lint`, `NEXORA_REQUIRE_BROWSER=1 pnpm test`, `pnpm build` all exit 0. Vitest: 34 files, **883 passed, 0 skipped**. Browser: `map3d-runtime` 12 + `map-lifecycle-runtime` 3 = 15 passed. Lint printed no warnings. Android bundle export step not run (manual-only) |
| Static greps of source (providers, permissions, backup, deep links, geometry mutation, a11y props) | cloud clone | Done | AUDIT_FINDINGS F-04..F-12 |
| CI on this docs PR | GitHub Actions | Recorded in the PR | Documentation only; it re-runs the same suite on the docs commit |

## Not run (and why)

| Item | Status | Reason |
|---|---|---|
| Local typecheck/lint/test on the PC or in this container | Not run | The brief does not authorise dependency installation; CI on the exact SHA is the current automated record |
| APK install / execution, emulator, device, DHU | Not run | Not authorised by the brief |
| EAS build, EAS / Play Console / TestFlight queries | Not run | Not authorised |
| Render deployed commit, `/api/nexora/capabilities` | Not queried | No production provider contact |
| Re-derivation of APK sha256 / signer / alignment | Not run | APK not in this environment; owner figures used and labelled as such |
| Advisory refresh (`pnpm audit`) | Not run | Packet 1 (V6-SUPPLY-01) |

## Historical, not current

- 854/854 tests in 32 files (15 browser) at `af4f01f`: historical (PC folder; not read here).
- 796/796 at `cc60538` (PACKET_E.md), 864 at `3f52fab` (PR #45): historical.
- Device: 1.3.2 build 9 SDK58-1/2/3 and N-1 pass, SDK58-4 partial (tester report 28 Nov). Nothing on 1.4.0, 1.5.0 or 1.5.1.
